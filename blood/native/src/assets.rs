//! Files compiled into the binary, read by name. Paths point at the TypeScript sources while both servers exist.

use crate::{ERR_INTERNAL, Failure, reply, slice, utf8};

fn asset(name: &str) -> Option<&'static [u8]> {
    Some(match name {
        "schema.sql" => include_bytes!("../../../packages/storage/src/sqlite/schema.sql"),
        "identity.txt" => include_bytes!("../../../packages/storage/src/identity.txt"),
        "chat.txt" => include_bytes!("../../../packages/harness/src/prompts/chat.txt"),
        "task.txt" => include_bytes!("../../../packages/harness/src/prompts/task.txt"),
        "tools.json" => include_bytes!("../../packages/harness/tools.json"),
        _ => return None,
    })
}

/// # Safety
/// `name` must address `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_asset(name: *const u8, len: usize) -> u64 {
    let name = unsafe { slice(name, len) };
    reply(|| {
        let name = utf8(name)?;
        let data = asset(name).ok_or_else(|| Failure::new(ERR_INTERNAL, format!("no embedded file {name}")))?;
        Ok(data.to_vec())
    })
}
