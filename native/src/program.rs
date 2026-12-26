//! Runs a program to its end for the Mac app, which has the server's own command beside it.

use crate::{ERR_INTERNAL, Failure, Reply, job, reply, slice};
use serde::Deserialize;
use std::io::Write;
use std::process::{Command, Stdio};

#[derive(Deserialize)]
struct Program {
    program: String,
    args: Vec<String>,
    /// Written to its standard input: what other users may not see among the arguments.
    input: String,
}

fn run(p: Program) -> Reply {
    let failed = |e: std::io::Error| Failure::new(ERR_INTERNAL, format!("Cannot run {}: {e}", p.program));
    let mut child = Command::new(&p.program)
        .args(&p.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(failed)?;
    if let Some(mut stdin) = child.stdin.take() {
        // One that ends without reading still says why.
        let _ = stdin.write_all(p.input.as_bytes());
    }
    let done = child.wait_with_output().map_err(failed)?;
    if done.status.success() {
        return Ok(done.stdout);
    }
    let why = String::from_utf8_lossy(&done.stderr).trim().to_owned();
    Err(Failure::new(ERR_INTERNAL, if why.is_empty() { done.status.to_string() } else { why }))
}

/// Starts the program described by `head` as a job. The job's reply is what it printed, or what it
/// wrote as its error when it did not succeed.
///
/// # Safety
/// The pointer must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_program_start(head: *const u8, head_len: usize) -> u64 {
    let head = unsafe { slice(head, head_len) };
    reply(|| {
        let program: Program = serde_json::from_slice(head).map_err(|e| Failure::new(ERR_INTERNAL, e.to_string()))?;
        job::start(async move {
            job::RUNTIME
                .spawn_blocking(move || run(program))
                .await
                .unwrap_or_else(|e| Err(Failure::new(ERR_INTERNAL, e.to_string())))
        })
    })
}
