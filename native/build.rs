//! Lists the built web app so `assets.rs` can compile it in. Without a build the list is empty.

use std::path::{Path, PathBuf};
use std::{env, fs};

fn collect(folder: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() { collect(&path, out) } else { out.push(path) }
    }
}

fn main() {
    let root = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("../apps/web/dist");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut files = Vec::new();
    collect(&root, &mut files);
    let mut names: Vec<(String, String)> = files
        .iter()
        .map(|f| (f.strip_prefix(&root).unwrap().to_string_lossy().into_owned(), f.to_string_lossy().into_owned()))
        .collect();
    names.sort();
    let rows: String = names.iter().map(|(name, path)| format!("    ({name:?}, include_bytes!({path:?})),\n")).collect();
    let text = format!("static WEB: &[(&str, &[u8])] = &[\n{rows}];\n");
    fs::write(Path::new(&env::var("OUT_DIR").unwrap()).join("web.rs"), text).unwrap();
}
