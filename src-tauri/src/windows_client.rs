//! Windows launch boundary for clients whose descendants create their own consoles.
//! No desktop switch or provider modification: STARTUPINFO names a private desktop.

use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::{
    ffi::OsStr,
    fs::OpenOptions,
    io,
    os::windows::{ffi::OsStrExt, io::OwnedHandle},
    path::Path,
    ptr::{null, null_mut},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::ChildStdout};
use windows_sys::Win32::{
    Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Security::SECURITY_ATTRIBUTES,
    System::{
        Pipes::CreatePipe,
        StationsAndDesktops::{
            CloseDesktop, CreateDesktopW, DESKTOP_CREATEMENU, DESKTOP_CREATEWINDOW,
            DESKTOP_ENUMERATE, DESKTOP_READOBJECTS, DESKTOP_WRITEOBJECTS, HDESK,
        },
        Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
            InitializeProcThreadAttributeList, TerminateProcess, UpdateProcThreadAttribute,
            WaitForSingleObject, CREATE_NO_WINDOW, EXTENDED_STARTUPINFO_PRESENT,
            PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES,
            STARTUPINFOEXW,
        },
    },
};

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain(Some(0)).collect()
}

struct Desktop {
    handle: HDESK,
    name: Vec<u16>,
}
// This desktop is never attached to a thread. Its handle can be closed on any worker.
unsafe impl Send for Desktop {}
// Spawns only read its handle/name; Windows manages concurrent access to the object.
unsafe impl Sync for Desktop {}

impl Drop for Desktop {
    fn drop(&mut self) {
        // SAFETY: we own this handle and never call SetThreadDesktop with it.
        unsafe { CloseDesktop(self.handle) };
    }
}

fn private_desktop() -> io::Result<Arc<Desktop>> {
    // Keep the desktop alive for the app's lifetime, including between polls when
    // an updater may outlive the direct usage child. The OS closes it on app exit.
    static DESKTOP: Mutex<Option<Arc<Desktop>>> = Mutex::new(None);
    let mut saved = DESKTOP
        .lock()
        .map_err(|_| io::Error::other("Desktop lock poisoned"))?;
    if let Some(desktop) = saved.as_ref() {
        return Ok(desktop.clone());
    }
    let name = wide(OsStr::new(&format!(
        "PeterMeter-agy-{}",
        std::process::id()
    )));
    // SAFETY: valid NUL-terminated name, no attachment or desktop switching.
    let handle = unsafe {
        CreateDesktopW(
            name.as_ptr(),
            null(),
            null(),
            0,
            DESKTOP_CREATEWINDOW
                | DESKTOP_CREATEMENU
                | DESKTOP_READOBJECTS
                | DESKTOP_WRITEOBJECTS
                | DESKTOP_ENUMERATE,
            null(),
        )
    };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let desktop = Arc::new(Desktop { handle, name });
    *saved = Some(desktop.clone());
    Ok(desktop)
}

struct Attributes(Vec<usize>);

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: the buffer contains an initialized attribute list.
        unsafe { DeleteProcThreadAttributeList(self.0.as_mut_ptr().cast()) };
    }
}

struct Child {
    process: OwnedHandle,
    _desktop: Arc<Desktop>,
    reaped: bool,
}

impl Child {
    async fn wait(&mut self) -> io::Result<bool> {
        loop {
            // SAFETY: the process handle remains owned for this entire wait.
            match unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) } {
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    if unsafe { GetExitCodeProcess(self.process.as_raw_handle(), &mut code) } == 0 {
                        return Err(io::Error::last_os_error());
                    }
                    self.reaped = true;
                    return Ok(code == 0);
                }
                WAIT_TIMEOUT => {}
                _ => return Err(io::Error::last_os_error()),
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        if !self.reaped {
            // SAFETY: only the process we created, never a discovered/existing daemon.
            unsafe { TerminateProcess(self.process.as_raw_handle(), 1) };
        }
    }
}

fn spawn(exe: &Path, args: &[&str], work: &Path) -> io::Result<(Child, ChildStdout)> {
    // Arguments here are fixed usage flags. Reject quotes/NUL instead of introducing
    // a second general-purpose Windows argument-escaping implementation.
    if exe.as_os_str().encode_wide().any(|c| c == 0 || c == 34)
        || args.iter().any(|s| s.contains(['\0', '"']))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid client argument",
        ));
    }
    let mut line: Vec<u16> = "\"".encode_utf16().collect();
    line.extend(exe.as_os_str().encode_wide());
    line.extend("\"".encode_utf16());
    for arg in args {
        line.extend(" \"".encode_utf16());
        line.extend(arg.encode_utf16());
        line.extend("\"".encode_utf16());
    }
    line.push(0);
    let exe = wide(exe.as_os_str());
    let work = wide(work.as_os_str());
    let desktop = private_desktop()?;
    let mut name = desktop.name.clone();

    // SAFETY: all API buffers are initialized and live through CreateProcessW.
    // Every successfully created handle immediately gets an owning RAII wrapper.
    unsafe {
        let security = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: null_mut(),
            bInheritHandle: 1,
        };
        let (mut read, mut write): (HANDLE, HANDLE) = (null_mut(), null_mut());
        if CreatePipe(&mut read, &mut write, &security, 0) == 0 {
            return Err(io::Error::last_os_error());
        }
        let read = OwnedHandle::from_raw_handle(read);
        let write = OwnedHandle::from_raw_handle(write);
        if SetHandleInformation(read.as_raw_handle(), HANDLE_FLAG_INHERIT, 0) == 0 {
            return Err(io::Error::last_os_error());
        }
        let null_file: OwnedHandle = OpenOptions::new()
            .read(true)
            .write(true)
            .open("NUL")?
            .into();
        if SetHandleInformation(
            null_file.as_raw_handle(),
            HANDLE_FLAG_INHERIT,
            HANDLE_FLAG_INHERIT,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        // An explicit handle list prevents passing any unrelated app handles to agy.
        let handles = [write.as_raw_handle(), null_file.as_raw_handle()];
        let mut size = 0;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        let mut buffer = vec![0usize; size.div_ceil(size_of::<usize>())];
        if InitializeProcThreadAttributeList(buffer.as_mut_ptr().cast(), 1, 0, &mut size) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut attributes = Attributes(buffer);
        let list = attributes.0.as_mut_ptr().cast();
        if UpdateProcThreadAttribute(
            list,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_ptr().cast(),
            size_of_val(&handles),
            null_mut(),
            null(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut startup: STARTUPINFOEXW = std::mem::zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.lpDesktop = name.as_mut_ptr();
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = null_file.as_raw_handle();
        startup.StartupInfo.hStdOutput = write.as_raw_handle();
        startup.StartupInfo.hStdError = null_file.as_raw_handle();
        startup.lpAttributeList = list;
        let mut info: PROCESS_INFORMATION = std::mem::zeroed();
        if CreateProcessW(
            exe.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
            null(),
            work.as_ptr(),
            &startup.StartupInfo,
            &mut info,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let child = Child {
            process: OwnedHandle::from_raw_handle(info.hProcess),
            _desktop: desktop,
            reaped: false,
        };
        drop(OwnedHandle::from_raw_handle(info.hThread));
        drop(write);
        // Same Tokio pipe adapter as ordinary tokio::process children.
        let stdout = ChildStdout::from_std(std::process::ChildStdout::from(read))?;
        Ok((child, stdout))
    }
}

pub async fn output(
    exe: &Path,
    args: &[&str],
    work: &Path,
    max_output: u64,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    // Fail closed: a failed private-desktop launch must not fall back to the visible one.
    let (mut child, stdout) = spawn(exe, args, work)
        .map_err(|_| "Could not start the official usage client on a private desktop.")?;
    tokio::time::timeout(timeout, async {
        let read = async {
            let mut bytes = Vec::new();
            stdout.take(max_output + 1).read_to_end(&mut bytes).await?;
            Ok::<_, io::Error>(bytes)
        };
        let (success, bytes) = tokio::try_join!(child.wait(), read)
            .map_err(|_| "Could not read official client output.")?;
        if bytes.len() as u64 > max_output {
            return Err("Usage response exceeded the size limit.".into());
        }
        if !success {
            return Err("Usage client failed. Check its sign-in; retrying automatically.".into());
        }
        Ok(bytes)
    })
    .await
    .unwrap_or_else(|_| Err("Usage check timed out; retrying with backoff.".into()))
    // Dropping `child` also terminates it on timeout, read failure, or task cancellation.
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::windows::process::CommandExt, process::Command};
    use windows_sys::Win32::System::{
        StationsAndDesktops::{GetThreadDesktop, GetUserObjectInformationW, UOI_NAME},
        Threading::{GetCurrentThreadId, CREATE_NEW_CONSOLE},
    };

    // These two entry points run only as children of the integration test below.
    #[test]
    #[ignore = "private-desktop child entry point"]
    fn desktop_helper() {
        assert_private_desktop();
        let status = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "windows_client::tests::console_helper",
                "--ignored",
                "--nocapture",
            ])
            .creation_flags(CREATE_NEW_CONSOLE)
            .status()
            .unwrap();
        assert!(status.success());
    }

    #[test]
    #[ignore = "new-console grandchild entry point"]
    fn console_helper() {
        assert_private_desktop();
        println!("grandchild-private-desktop-ok");
        // Keep the deliberately new console alive long enough for native watchers.
        std::thread::sleep(Duration::from_millis(500));
    }

    fn assert_private_desktop() {
        let mut name = [0u16; 256];
        let mut needed = 0;
        // SAFETY: borrowed desktop, correctly sized output buffer.
        unsafe {
            let desktop = GetThreadDesktop(GetCurrentThreadId());
            assert_ne!(
                GetUserObjectInformationW(
                    desktop,
                    UOI_NAME,
                    name.as_mut_ptr().cast(),
                    size_of_val(&name) as u32,
                    &mut needed
                ),
                0
            );
        }
        let end = name.iter().position(|&c| c == 0).unwrap();
        assert!(String::from_utf16_lossy(&name[..end]).starts_with("PeterMeter-agy-"));
    }

    #[tokio::test]
    async fn new_console_grandchild_inherits_private_desktop_and_output() {
        let bytes = output(
            &std::env::current_exe().unwrap(),
            &[
                "--exact",
                "windows_client::tests::desktop_helper",
                "--ignored",
                "--nocapture",
            ],
            &std::env::temp_dir(),
            65536,
            Duration::from_secs(10),
        )
        .await
        .unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains("grandchild-private-desktop-ok"));
    }

    #[tokio::test]
    async fn output_limit_and_failed_launch_are_errors() {
        let exe = std::env::current_exe().unwrap();
        let bytes = output(
            &exe,
            &["--list"],
            &std::env::temp_dir(),
            8,
            Duration::from_secs(10),
        )
        .await;
        assert_eq!(
            bytes.unwrap_err(),
            "Usage response exceeded the size limit."
        );
        assert!(spawn(
            Path::new("missing-official-client.exe"),
            &[],
            &std::env::temp_dir()
        )
        .is_err());
    }

    #[tokio::test]
    async fn dropping_owned_child_terminates_only_that_process() {
        let (child, _stdout) = spawn(
            &std::env::current_exe().unwrap(),
            &[
                "--exact",
                "windows_client::tests::sleep_helper",
                "--ignored",
            ],
            &std::env::temp_dir(),
        )
        .unwrap();
        let process = child.process.try_clone().unwrap();
        drop(child);
        // SAFETY: cloned handle keeps the owned process object alive after Drop.
        assert_eq!(
            unsafe { WaitForSingleObject(process.as_raw_handle(), 5000) },
            WAIT_OBJECT_0
        );
    }

    #[tokio::test]
    async fn timeout_bounds_a_stalled_client() {
        let result = output(
            &std::env::current_exe().unwrap(),
            &[
                "--exact",
                "windows_client::tests::sleep_helper",
                "--ignored",
            ],
            &std::env::temp_dir(),
            65536,
            Duration::from_millis(50),
        )
        .await;
        assert_eq!(
            result.unwrap_err(),
            "Usage check timed out; retrying with backoff."
        );
    }

    #[test]
    #[ignore = "cancellation child entry point"]
    fn sleep_helper() {
        std::thread::sleep(Duration::from_secs(30));
    }
}
