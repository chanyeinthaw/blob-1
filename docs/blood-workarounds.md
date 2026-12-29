# Blood workarounds

Code we carry because of a bug or limit in Blood. Check every entry when the compiler version changes, and drop the ones Blood has fixed.

Last checked with Blood 0.0.26.

## Setting a spawned program's working directory

- **Added:** with Blood 0.0.22.
- **Upstream:** [anomalyco/blood#2383](https://github.com/anomalyco/blood/issues/2383), open when added.
- **Blood's own call:** `std.sys.actions_dir(mut actions, path)`.

Blood 0.0.21 made `std.sys.ProcSys.actions_dir` macOS only. The portable replacement, `std.sys.actions_dir`, reaches the C library through a service of its own, and a layer that calls it cannot be provided anywhere. `Process.Live` and `Rpc.Live` both start programs, so we make the call from the Rust library instead.

### Where it is

- `native/src/lib.rs`: `blob_spawn_chdir`.
- `packages/native/src/reply.blood`: `Ffi.spawn_chdir`.
- `packages/native/src/spawn.blood`: `spawn` calls it and needs `Ffi`.
- `packages/native/src/process.blood` and `rpc.blood`: the layers need `Ffi`.
- `packages/native/src/native_tests.blood`: two tests provide `Ffi`.

### Is it fixed?

Put this in an empty directory, and set `BLOOD_DB` to a directory outside it. `blood check` passes once the bug is gone, and until then says `cannot provide layer` `repro.Runner.Live`.

`package.blood`:

```blood
Package {
    name: "repro"
    src: "src"
    entry: "repro.main"
    caps: [.Process]
    ffi: Ffi { symbols: ["repro_*"] }
}
```

`src/main.blood`:

```blood
namespace repro

pub service Runner { fn run() -> i32 }

pub layer Runner.Live: Runner needs { std.sys.ProcSys } {
    fn run() -> i32 {
        let actions = std.sys.SpawnActions { words: [0; 12] }
        let _ = std.sys.ProcSys.actions_init(mut actions)
        std.sys.actions_dir(mut actions, "/")
    }
}

pub fn main() -> u8 {
    provide { std.sys.Host } { provide { Runner.Live } { let _ = Runner.run() } }
    0
}
```

### Switching back

1. In `spawn.blood`, replace the `Ffi.spawn_chdir` line with `let unmoved = std.sys.actions_dir(mut actions, s.cwd)`.
2. Remove `Ffi` from the `needs` of `spawn`, `Process.Live` and `Rpc.Live`, and from the two tests.
3. Delete `Ffi.spawn_chdir` and `blob_spawn_chdir`.
4. Run `scripts/blood.sh check`, `scripts/blood.sh test --release packages/native` and `pnpm build`.

## psychoscript as a fetched workspace member

`scripts/setup.sh` fetches psychoscript's Blood port at a pinned commit into `.toolchain/psychoscript`, because `blood pkg` cannot fetch a package from a subfolder whose workspace is not the repository's root. If that works, use a `.Git` dependency instead.

A `.Git` dependency also cannot carry our patch. `scripts/psychoscript.patch` makes a program that returns a promise wait for it, as the TypeScript version does. To check a newer commit, change `script_rev`, drop the patch, and run a program that ends in `return tools.bash({ command: "echo 1" })`.

Wrapping the program in an async function on our side would also wait, but then a program without `return` gives nothing. `execute` promises that its last expression is the result.

## Our part of Blood's UI

`scripts/native-app.sh` puts the files in `apps/desktop/ui` into its copy of Blood's UI, then applies `apps/desktop/blood-ui.patch`. New code goes into those files. The patch only holds what has to change inside Blood's own files. Without a display, the app on Linux shows Chinese and emoji as boxes, because Blood has one fallback font there.

### Scrollbars and scroll gestures

- **Added:** with Blood 0.0.22.
- **Upstream:** [anomalyco/blood#485](https://github.com/anomalyco/blood/issues/485), open when added.

Blood's scroll views have no scrollbar, so `place_thumbs` in `scene.blood` positions one that `scroll_barred` in `theme.blood` draws, and shows it for a second after a scroll. The patch also keeps one wheel gesture to one scroll view, as browsers do (`wheel_owner`): Blood does so only for the momentum after a gesture. `show_caret` scrolls to the text caret. When Blood has scrollbars, use them and drop `place_thumbs`.

### The Mac window

`blob_mac.m` reports full screen (`blob_fullscreen`) and dragged files (`blob_dragged`), gives the files and pictures on the clipboard (`blob_pasted`), and has the menu bar icon and the web view. In `shell_mac.m` the patch makes the close button hide the app and uses the compact title bar, which Blood's `Toolbar.Unified` has no setting for. A right click is released at once (`rightMouseDown:`), because the menu it opens takes the real release.

In `metal_mac.m` it lets glyphs of a taller fallback font, such as Burmese, reach past their line's box, and keeps two screen buffers instead of three.
