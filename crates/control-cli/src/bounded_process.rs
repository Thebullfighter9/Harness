use std::{
    env,
    ffi::{OsStr, OsString},
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const PROCESS_CLEANUP_TIMEOUT: Duration = Duration::from_millis(1_000);
const READER_CLEANUP_TIMEOUT: Duration = Duration::from_millis(500);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
// One refresh can run six tool probes plus the three other process-backed providers.
// Two readers per child require 18 slots; two spare slots keep cleanup fail-closed.
const MAX_READER_THREADS: usize = 20;
static ACTIVE_READER_THREADS: AtomicUsize = AtomicUsize::new(0);
static ACTIVE_PROCESS_OPERATIONS: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone, Debug)]
pub(crate) struct ProcessLimits {
    pub timeout: Duration,
    pub maximum_output_bytes: usize,
    pub cancellation: Option<Arc<AtomicBool>>,
}

#[derive(Debug)]
pub(crate) struct CapturedOutput {
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

#[derive(Debug)]
pub(crate) enum ProcessOutcome {
    Completed {
        success: bool,
        stdout: CapturedOutput,
        stderr: CapturedOutput,
    },
    SpawnFailed(std::io::Error),
    TimedOut,
    Cancelled,
}

struct ProcessOperationGuard;

impl Drop for ProcessOperationGuard {
    fn drop(&mut self) {
        ACTIVE_PROCESS_OPERATIONS.fetch_sub(1, Ordering::AcqRel);
    }
}

fn process_operation_guard() -> ProcessOperationGuard {
    ACTIVE_PROCESS_OPERATIONS.fetch_add(1, Ordering::AcqRel);
    ProcessOperationGuard
}

pub(crate) fn wait_for_bounded_processes(timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if ACTIVE_PROCESS_OPERATIONS.load(Ordering::Acquire) == 0 {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(5));
    }
}

pub(crate) fn run_bounded_process(
    executable: &Path,
    args: &[OsString],
    limits: &ProcessLimits,
) -> ProcessOutcome {
    let _operation = process_operation_guard();
    if limits
        .cancellation
        .as_ref()
        .is_some_and(|signal| signal.load(Ordering::Acquire))
    {
        return ProcessOutcome::Cancelled;
    }
    let mut command = command_for_executable(executable, args);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return ProcessOutcome::SpawnFailed(error),
    };

    let stdout_reader = child
        .stdout
        .take()
        .and_then(|reader| spawn_bounded_reader(reader, limits.maximum_output_bytes));
    let stderr_reader = child
        .stderr
        .take()
        .and_then(|reader| spawn_bounded_reader(reader, limits.maximum_output_bytes));
    let deadline = Instant::now() + limits.timeout;

    let status = loop {
        if limits
            .cancellation
            .as_ref()
            .is_some_and(|signal| signal.load(Ordering::Acquire))
        {
            terminate_process_tree(&mut child, PROCESS_CLEANUP_TIMEOUT);
            let reader_deadline = Instant::now() + READER_CLEANUP_TIMEOUT;
            let _ = collect_reader(stdout_reader, reader_deadline);
            let _ = collect_reader(stderr_reader, reader_deadline);
            return ProcessOutcome::Cancelled;
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                terminate_process_tree(&mut child, PROCESS_CLEANUP_TIMEOUT);
                let reader_deadline = Instant::now() + READER_CLEANUP_TIMEOUT;
                let _ = collect_reader(stdout_reader, reader_deadline);
                let _ = collect_reader(stderr_reader, reader_deadline);
                return ProcessOutcome::TimedOut;
            }
            Err(error) => {
                terminate_process_tree(&mut child, PROCESS_CLEANUP_TIMEOUT);
                let reader_deadline = Instant::now() + READER_CLEANUP_TIMEOUT;
                let _ = collect_reader(stdout_reader, reader_deadline);
                let _ = collect_reader(stderr_reader, reader_deadline);
                return ProcessOutcome::SpawnFailed(error);
            }
        }
    };

    let reader_deadline = Instant::now() + READER_CLEANUP_TIMEOUT;
    ProcessOutcome::Completed {
        success: status.success(),
        stdout: collect_reader(stdout_reader, reader_deadline),
        stderr: collect_reader(stderr_reader, reader_deadline),
    }
}

#[cfg(windows)]
fn terminate_process_tree(child: &mut Child, timeout: Duration) {
    let deadline = Instant::now() + timeout;
    let taskkill = env::var_os("SystemRoot")
        .map(PathBuf::from)
        .map(|root| root.join("System32").join("taskkill.exe"));
    if let Some(taskkill) = taskkill.filter(|path| path.is_file())
        && let Ok(mut killer) = Command::new(taskkill)
            .arg("/PID")
            .arg(child.id().to_string())
            .args(["/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    {
        wait_or_kill_until(&mut killer, deadline);
    }
    let _ = child.kill();
    wait_or_kill_until(child, deadline);
}

#[cfg(not(windows))]
fn terminate_process_tree(child: &mut Child, timeout: Duration) {
    let deadline = Instant::now() + timeout;
    let _ = child.kill();
    wait_or_kill_until(child, deadline);
}

fn wait_or_kill_until(child: &mut Child, deadline: Instant) {
    loop {
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => return,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                let _ = child.kill();
                let final_deadline = Instant::now() + Duration::from_millis(100);
                while Instant::now() < final_deadline {
                    if child.try_wait().ok().flatten().is_some() {
                        return;
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                return;
            }
        }
    }
}

struct BoundedReader {
    receiver: mpsc::Receiver<CapturedOutput>,
}

struct ReaderThreadGuard<'a>(&'a AtomicUsize);

impl Drop for ReaderThreadGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn claim_reader_slot(active: &AtomicUsize, maximum: usize) -> Option<ReaderThreadGuard<'_>> {
    active
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |count| {
            (count < maximum).then_some(count + 1)
        })
        .ok()
        .map(|_| ReaderThreadGuard(active))
}

fn spawn_bounded_reader<R>(mut reader: R, maximum_output_bytes: usize) -> Option<BoundedReader>
where
    R: Read + Send + 'static,
{
    let guard = claim_reader_slot(&ACTIVE_READER_THREADS, MAX_READER_THREADS)?;
    let (sender, receiver) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let _guard = guard;
        let mut bytes = Vec::with_capacity(maximum_output_bytes.min(8 * 1024));
        let mut truncated = false;
        let mut buffer = [0_u8; 8 * 1024];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    let remaining = maximum_output_bytes.saturating_sub(bytes.len());
                    let retained = remaining.min(count);
                    bytes.extend_from_slice(&buffer[..retained]);
                    truncated |= retained < count;
                }
            }
        }
        let _ = sender.send(CapturedOutput { bytes, truncated });
    });
    Some(BoundedReader { receiver })
}

fn collect_reader(reader: Option<BoundedReader>, deadline: Instant) -> CapturedOutput {
    reader
        .and_then(|reader| {
            reader
                .receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .ok()
        })
        .unwrap_or_else(|| CapturedOutput {
            bytes: Vec::new(),
            truncated: true,
        })
}

#[cfg(windows)]
fn command_for_executable(executable: &Path, args: &[OsString]) -> Command {
    let extension = executable
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or_default();
    let mut command = if extension.eq_ignore_ascii_case("cmd")
        || extension.eq_ignore_ascii_case("bat")
    {
        let mut line = quote_cmd_token(&executable.to_string_lossy());
        for argument in args {
            line.push(' ');
            line.push_str(&quote_cmd_token(&argument.to_string_lossy()));
        }
        let mut command = Command::new(env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into()));
        command.args(["/d", "/s", "/c"]);
        command.raw_arg(format!("\"{line}\""));
        command
    } else {
        let mut command = Command::new(executable);
        command.args(args);
        command
    };
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

#[cfg(not(windows))]
fn command_for_executable(executable: &Path, args: &[OsString]) -> Command {
    let mut command = Command::new(executable);
    command.args(args);
    command
}

#[cfg(windows)]
fn quote_cmd_token(token: &str) -> String {
    format!("\"{}\"", token.replace('"', "\"\""))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    #[cfg(windows)]
    struct TestChild(Child);

    #[cfg(windows)]
    impl Drop for TestChild {
        fn drop(&mut self) {
            terminate_process_tree(&mut self.0, PROCESS_CLEANUP_TIMEOUT);
        }
    }

    #[cfg(windows)]
    fn process_is_running(process_id: u32) -> bool {
        let Some(tasklist) = env::var_os("SystemRoot")
            .map(PathBuf::from)
            .map(|root| root.join("System32").join("tasklist.exe"))
            .filter(|path| path.is_file())
        else {
            return false;
        };
        let mut command = Command::new(tasklist);
        command
            .args(["/FI", &format!("PID eq {process_id}"), "/FO", "CSV", "/NH"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        command
            .output()
            .ok()
            .filter(|output| output.status.success())
            .is_some_and(|output| {
                String::from_utf8_lossy(&output.stdout).contains(&format!("\",\"{process_id}\","))
            })
    }

    #[cfg(windows)]
    fn terminate_test_process(process_id: u32) {
        let Some(taskkill) = env::var_os("SystemRoot")
            .map(PathBuf::from)
            .map(|root| root.join("System32").join("taskkill.exe"))
            .filter(|path| path.is_file())
        else {
            return;
        };
        let mut command = Command::new(taskkill);
        let _ = command
            .arg("/PID")
            .arg(process_id.to_string())
            .args(["/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }

    #[test]
    fn bounded_reader_drains_and_marks_truncation() {
        let input = vec![b'x'; 32 * 1024];
        let output = spawn_bounded_reader(std::io::Cursor::new(input), 1024)
            .expect("reader capacity")
            .receiver
            .recv_timeout(Duration::from_secs(1))
            .expect("reader should complete");

        assert_eq!(output.bytes.len(), 1024);
        assert!(output.truncated);
    }

    #[test]
    fn reader_admission_covers_the_nine_process_refresh_peak() {
        let active = AtomicUsize::new(0);
        let ready = Barrier::new(19);
        let release = Barrier::new(19);
        thread::scope(|scope| {
            for _ in 0..18 {
                scope.spawn(|| {
                    let _guard = claim_reader_slot(&active, MAX_READER_THREADS)
                        .expect("nine process probes need eighteen readers");
                    ready.wait();
                    release.wait();
                });
            }
            ready.wait();
            assert_eq!(active.load(Ordering::Acquire), 18);
            let first_headroom =
                claim_reader_slot(&active, MAX_READER_THREADS).expect("first headroom slot");
            let second_headroom =
                claim_reader_slot(&active, MAX_READER_THREADS).expect("second headroom slot");
            assert!(claim_reader_slot(&active, MAX_READER_THREADS).is_none());
            drop((first_headroom, second_headroom));
            release.wait();
        });
        assert_eq!(active.load(Ordering::Acquire), 0);
    }

    #[cfg(windows)]
    #[test]
    fn cancellation_terminates_descendants_without_touching_an_unrelated_process() {
        let system_root = env::var_os("SystemRoot")
            .map(PathBuf::from)
            .expect("SystemRoot should be available");
        let ping = system_root.join("System32").join("ping.exe");
        let powershell = system_root
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        assert!(ping.is_file());
        assert!(powershell.is_file());

        let mut sentinel_command = Command::new(&ping);
        sentinel_command
            .args(["-t", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let mut sentinel = TestChild(sentinel_command.spawn().expect("start unrelated sentinel"));
        let sentinel_id = sentinel.0.id();

        let pid_file = env::temp_dir().join(format!(
            "rbx-control-bounded-process-{}-{}.pid",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("system clock should be after the Unix epoch")
                .as_nanos()
        ));
        let escaped_ping = ping.to_string_lossy().replace('\'', "''");
        let escaped_pid_file = pid_file.to_string_lossy().replace('\'', "''");
        let script = format!(
            "$child = Start-Process -FilePath '{escaped_ping}' -ArgumentList @('-t', '127.0.0.1') -PassThru -WindowStyle Hidden; [IO.File]::WriteAllText('{escaped_pid_file}', [string]$child.Id); Wait-Process -Id $child.Id"
        );
        let args = vec![
            OsString::from("-NoLogo"),
            OsString::from("-NoProfile"),
            OsString::from("-NonInteractive"),
            OsString::from("-Command"),
            OsString::from(script),
        ];
        let cancellation = Arc::new(AtomicBool::new(false));
        let worker_cancellation = Arc::clone(&cancellation);
        let worker = thread::spawn(move || {
            run_bounded_process(
                &powershell,
                &args,
                &ProcessLimits {
                    timeout: Duration::from_secs(30),
                    maximum_output_bytes: 4_096,
                    cancellation: Some(worker_cancellation),
                },
            )
        });

        let pid_deadline = Instant::now() + Duration::from_secs(3);
        while !pid_file.is_file() && Instant::now() < pid_deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let descendant_id = std::fs::read_to_string(&pid_file)
            .expect("descendant pid should be published")
            .parse::<u32>()
            .expect("descendant pid should be numeric");
        assert!(process_is_running(descendant_id));

        cancellation.store(true, Ordering::Release);
        let outcome = worker.join().expect("bounded process worker should join");
        assert!(matches!(outcome, ProcessOutcome::Cancelled));
        assert!(wait_for_bounded_processes(Duration::from_secs(1)));

        let stopped_deadline = Instant::now() + Duration::from_secs(2);
        while process_is_running(descendant_id) && Instant::now() < stopped_deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let descendant_stopped = !process_is_running(descendant_id);
        if !descendant_stopped {
            terminate_test_process(descendant_id);
        }
        let sentinel_running = sentinel.0.try_wait().is_ok_and(|status| status.is_none());
        let _ = std::fs::remove_file(&pid_file);

        assert!(
            descendant_stopped,
            "the provider descendant must not survive cancellation"
        );
        assert!(
            sentinel_running,
            "an unrelated process must not be terminated"
        );
        assert_eq!(sentinel.0.id(), sentinel_id);
    }
}
