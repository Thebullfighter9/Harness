use std::{
    env,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};

#[cfg(test)]
use std::time::Instant;

use serde::Serialize;

use crate::bounded_process::{ProcessLimits, ProcessOutcome, run_bounded_process};

const MAX_OUTPUT_BYTES: usize = 16 * 1024;
const MAX_VERSION_CHARS: usize = 512;
const TOOL_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum DoctorStatus {
    Failed,
    Ready,
    TimedOut,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum OverallStatus {
    NeedsAttention,
    Ready,
}

#[derive(Debug, Serialize)]
struct DoctorError {
    category: &'static str,
    message: String,
}

#[derive(Debug, Serialize)]
struct ToolResult {
    id: &'static str,
    display_name: &'static str,
    required: bool,
    status: DoctorStatus,
    executable: Option<String>,
    version: Option<String>,
    error: Option<DoctorError>,
}

#[derive(Debug, Serialize)]
struct DoctorReport {
    schema_version: u32,
    scope: &'static str,
    overall: OverallStatus,
    timeout_ms: u128,
    tools: Vec<ToolResult>,
}

#[derive(Clone, Copy)]
struct ToolSpec {
    id: &'static str,
    display_name: &'static str,
    command: &'static str,
    args: &'static [&'static str],
    required: bool,
}

const TOOL_SPECS: &[ToolSpec] = &[
    ToolSpec {
        id: "git",
        display_name: "Git",
        command: "git",
        args: &["--version"],
        required: true,
    },
    ToolSpec {
        id: "node",
        display_name: "Node.js",
        command: "node",
        args: &["--version"],
        required: true,
    },
    ToolSpec {
        id: "npm",
        display_name: "npm",
        command: "npm",
        args: &["--version"],
        required: true,
    },
    ToolSpec {
        id: "rustc",
        display_name: "Rust",
        command: "rustc",
        args: &["--version"],
        required: true,
    },
    ToolSpec {
        id: "cargo",
        display_name: "Cargo",
        command: "cargo",
        args: &["--version"],
        required: true,
    },
    ToolSpec {
        id: "codex",
        display_name: "Codex CLI",
        command: "codex",
        args: &["--version"],
        required: false,
    },
];

#[must_use]
pub fn execute(json: bool) -> ExitCode {
    let report = collect_report();

    if json {
        match serde_json::to_string_pretty(&report) {
            Ok(output) => println!("{output}"),
            Err(error) => {
                eprintln!("doctor serialization failed: {error}");
                return ExitCode::from(2);
            }
        }
    } else {
        print_text_report(&report);
    }

    if report.overall == OverallStatus::Ready {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}

fn collect_report() -> DoctorReport {
    let tools = TOOL_SPECS
        .iter()
        .copied()
        .map(|spec| inspect_tool(spec, TOOL_TIMEOUT))
        .collect::<Vec<_>>();
    let overall = if tools
        .iter()
        .filter(|tool| tool.required)
        .all(|tool| tool.status == DoctorStatus::Ready)
    {
        OverallStatus::Ready
    } else {
        OverallStatus::NeedsAttention
    };

    DoctorReport {
        schema_version: 1,
        scope: "phase_1_foundation",
        overall,
        timeout_ms: TOOL_TIMEOUT.as_millis(),
        tools,
    }
}

fn inspect_tool(spec: ToolSpec, timeout: Duration) -> ToolResult {
    let Some(executable) = resolve_executable(spec.command) else {
        return ToolResult {
            id: spec.id,
            display_name: spec.display_name,
            required: spec.required,
            status: DoctorStatus::Unavailable,
            executable: None,
            version: None,
            error: Some(DoctorError {
                category: "not_found",
                message: "Executable was not found on PATH.".to_owned(),
            }),
        };
    };

    let executable_display = executable.to_string_lossy().into_owned();
    match run_bounded(&executable, spec.args, timeout) {
        RunOutcome::Completed { success, output } if success => ToolResult {
            id: spec.id,
            display_name: spec.display_name,
            required: spec.required,
            status: DoctorStatus::Ready,
            executable: Some(executable_display),
            version: Some(first_bounded_line(&output)),
            error: None,
        },
        RunOutcome::Completed { output, .. } => ToolResult {
            id: spec.id,
            display_name: spec.display_name,
            required: spec.required,
            status: DoctorStatus::Failed,
            executable: Some(executable_display),
            version: None,
            error: Some(DoctorError {
                category: "nonzero_exit",
                message: first_bounded_line(&output),
            }),
        },
        RunOutcome::SpawnFailed(error) => ToolResult {
            id: spec.id,
            display_name: spec.display_name,
            required: spec.required,
            status: DoctorStatus::Failed,
            executable: Some(executable_display),
            version: None,
            error: Some(DoctorError {
                category: if error.kind() == std::io::ErrorKind::PermissionDenied {
                    "permission_denied"
                } else {
                    "spawn_failed"
                },
                message: bounded_text(&error.to_string()),
            }),
        },
        RunOutcome::TimedOut => ToolResult {
            id: spec.id,
            display_name: spec.display_name,
            required: spec.required,
            status: DoctorStatus::TimedOut,
            executable: Some(executable_display),
            version: None,
            error: Some(DoctorError {
                category: "timeout",
                message: format!("Version check exceeded {}ms.", timeout.as_millis()),
            }),
        },
    }
}

enum RunOutcome {
    Completed { success: bool, output: String },
    SpawnFailed(std::io::Error),
    TimedOut,
}

fn run_bounded(executable: &Path, args: &[&str], timeout: Duration) -> RunOutcome {
    let arguments = args.iter().map(OsString::from).collect::<Vec<_>>();
    match run_bounded_process(
        executable,
        &arguments,
        &ProcessLimits {
            timeout,
            maximum_output_bytes: MAX_OUTPUT_BYTES,
            cancellation: None,
        },
    ) {
        ProcessOutcome::Completed {
            success,
            stdout,
            stderr,
        } => {
            let selected = if stdout.bytes.iter().any(|byte| !byte.is_ascii_whitespace()) {
                stdout
            } else {
                stderr
            };
            let mut output = String::from_utf8_lossy(&selected.bytes).into_owned();
            if selected.truncated {
                output.push_str("\n[bounded output truncated]");
            }
            RunOutcome::Completed { success, output }
        }
        ProcessOutcome::SpawnFailed(error) => RunOutcome::SpawnFailed(error),
        ProcessOutcome::TimedOut | ProcessOutcome::Cancelled => RunOutcome::TimedOut,
    }
}

fn resolve_executable(command: &str) -> Option<PathBuf> {
    let command_path = Path::new(command);
    if command_path.components().count() > 1 {
        return canonical_file(command_path);
    }

    let path = env::var_os("PATH")?;
    for directory in env::split_paths(&path) {
        for candidate in executable_candidates(command) {
            if let Some(path) = canonical_file(&directory.join(candidate)) {
                return Some(path);
            }
        }
    }
    None
}

fn canonical_file(path: &Path) -> Option<PathBuf> {
    if !path.is_file() {
        return None;
    }
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());

    #[cfg(windows)]
    return Some(without_verbatim_prefix(canonical));

    #[cfg(not(windows))]
    Some(canonical)
}

#[cfg(windows)]
fn without_verbatim_prefix(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(unc_path) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc_path}"));
    }
    if let Some(drive_path) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(drive_path);
    }
    path
}

#[cfg(windows)]
fn executable_candidates(command: &str) -> Vec<String> {
    if Path::new(command).extension().is_some() {
        vec![command.to_owned()]
    } else {
        [
            format!("{command}.exe"),
            format!("{command}.cmd"),
            format!("{command}.bat"),
            format!("{command}.com"),
            command.to_owned(),
        ]
        .to_vec()
    }
}

#[cfg(not(windows))]
fn executable_candidates(command: &str) -> Vec<String> {
    vec![command.to_owned()]
}

fn first_bounded_line(output: &str) -> String {
    let line = output
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("No output.");
    bounded_text(line.trim())
}

fn bounded_text(text: &str) -> String {
    let mut output = text.chars().take(MAX_VERSION_CHARS).collect::<String>();
    if text.chars().count() > MAX_VERSION_CHARS {
        output.push_str("...");
    }
    output
}

fn print_text_report(report: &DoctorReport) {
    println!("RBX Control Doctor ({})", report.scope);
    for tool in &report.tools {
        let detail = tool
            .version
            .as_deref()
            .or_else(|| tool.error.as_ref().map(|error| error.message.as_str()))
            .unwrap_or("No detail.");
        println!("- {:?}: {} - {detail}", tool.status, tool.display_name);
    }
    println!("Overall: {:?}", report.overall);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_text_marks_truncation() {
        let input = "x".repeat(MAX_VERSION_CHARS + 1);
        let output = bounded_text(&input);

        assert_eq!(output.chars().count(), MAX_VERSION_CHARS + 3);
        assert!(output.ends_with("..."));
    }

    #[test]
    fn command_runner_collects_a_short_version() {
        let (command, args) = success_command();
        let executable = resolve_executable(command).expect("test command should exist");
        let outcome = run_bounded(&executable, args, Duration::from_secs(2));

        match outcome {
            RunOutcome::Completed { success, output } => {
                assert!(success);
                assert!(output.contains("doctor-ok"));
            }
            RunOutcome::SpawnFailed(error) => panic!("command failed to spawn: {error}"),
            RunOutcome::TimedOut => panic!("command unexpectedly timed out"),
        }
    }

    #[test]
    fn command_runner_enforces_timeout() {
        let (command, args) = slow_command();
        let executable = resolve_executable(command).expect("test command should exist");
        let outcome = run_bounded(&executable, args, Duration::from_millis(50));

        assert!(matches!(outcome, RunOutcome::TimedOut));
    }

    #[cfg(windows)]
    #[test]
    fn windows_resolution_prefers_native_executable_extensions() {
        assert_eq!(
            executable_candidates("npm"),
            ["npm.exe", "npm.cmd", "npm.bat", "npm.com", "npm"]
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_verbatim_paths_are_safe_for_command_shells() {
        assert_eq!(
            without_verbatim_prefix(PathBuf::from(r"\\?\C:\Tools\npm.cmd")),
            PathBuf::from(r"C:\Tools\npm.cmd")
        );
        assert_eq!(
            without_verbatim_prefix(PathBuf::from(r"\\?\UNC\server\share\tool.cmd")),
            PathBuf::from(r"\\server\share\tool.cmd")
        );
    }

    #[cfg(windows)]
    #[test]
    fn command_runner_timeout_does_not_wait_for_cmd_descendant_pipes() {
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system time should follow the Unix epoch")
            .as_nanos();
        let script = env::temp_dir().join(format!(
            "rbx-control-doctor-timeout-{}-{timestamp}.cmd",
            std::process::id()
        ));
        fs::write(
            &script,
            "@echo off\r\npowershell.exe -NoLogo -NoProfile -NonInteractive -Command \"Start-Sleep -Seconds 30\"\r\n",
        )
        .expect("timeout fixture should be written");

        let started = Instant::now();
        let outcome = run_bounded(&script, &[], Duration::from_millis(100));
        let elapsed = started.elapsed();
        let _ = fs::remove_file(&script);

        assert!(matches!(outcome, RunOutcome::TimedOut));
        assert!(
            elapsed < Duration::from_secs(5),
            "timeout handling took {elapsed:?}"
        );
    }

    #[cfg(windows)]
    fn success_command() -> (&'static str, &'static [&'static str]) {
        ("cmd.exe", &["/d", "/s", "/c", "echo doctor-ok"])
    }

    #[cfg(not(windows))]
    fn success_command() -> (&'static str, &'static [&'static str]) {
        ("sh", &["-c", "printf doctor-ok"])
    }

    #[cfg(windows)]
    fn slow_command() -> (&'static str, &'static [&'static str]) {
        (
            "powershell.exe",
            &[
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 2",
            ],
        )
    }

    #[cfg(not(windows))]
    fn slow_command() -> (&'static str, &'static [&'static str]) {
        ("sh", &["-c", "sleep 2"])
    }
}
