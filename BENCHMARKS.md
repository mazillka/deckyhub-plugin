# Decky Loader benchmarks: official and Rust fork

Measured on 23 December 2026 on one Steam Deck in Gaming Mode: official Decky Loader v4.0.1-pre1 and [beallio's Rust fork](https://github.com/beallio/decky-loader) v4.0.0-rust.6, on the same device with the same installed plugins (DeckyHub 3.6.4-rc.1 among them).

| Measure (lower is better) | Official | Rust fork |
| --- | ---: | ---: |
| Time to stop the service | 5.29 s | 0.14 s |
| Start until the loader answers | 2.38 s | 3.48 s |
| Start until all plugin processes are up | 7.63 s | 8.26 s |
| Memory, loader and plugins (PSS) | 631.9 MiB | 409.9 MiB |
| Idle CPU, share of one core | 4.30 % | 3.98 % |
| Processes in the service | 21 | 18 |
| Plugins running | 14 | 13 |

## Read this before comparing

- **The plugin sets differ by one.** The fork leaves plugins that need root off by default, and one installed plugin needs root. Its memory, CPU and start time count in the official column only, so part of the difference is that plugin, not the loader. How much was not measured.
- **One device, one session.** Another device, plugin set or version can give different numbers.
- **The versions are not the same base.** The official build is a 4.0.1 pre-release; the fork is its own 4.0.0 release.
- **Start and stop** are the service's, not what you see on screen: the time until Decky's menu is usable was not measured.
- The fork's [own benchmarks](https://github.com/beallio/decky-loader/blob/main/docs/guides/benchmarks.md) report a faster start. They were run in a virtual machine without Steam's interface, on older versions.

## How it was measured

[`devtools/deck/benchmark-loader.sh`](devtools/deck/benchmark-loader.sh), run on the device:

- 10 stop/start cycles of the `plugin_loader` service; the table has the median.
- "Loader answers": port 1337 responds. "All plugin processes up": the service's process count stopped changing.
- After 60 s of rest, 5 one-minute samples of memory (sum of PSS) and CPU time; the table has the median.

| Run | Stop (s), 10 cycles | Loader answers (s) | All processes up (s) |
| --- | --- | --- | --- |
| Official | 5.27 to 5.31 | 2.20 to 2.43 | 7.45 to 7.94 |
| Rust fork | 0.12 to 0.54 | 3.40 to 3.65 | 7.64 to 8.52 |

| Run | Memory (MiB), 5 samples | Idle CPU (%), 5 samples |
| --- | --- | --- |
| Official | 613.6 to 635.9 | 4.27 to 4.43 |
| Rust fork | 392.5 to 410.0 | 3.98 to 4.01 |
