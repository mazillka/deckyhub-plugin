# Third-party notices

DeckyHub is licensed under GPL-3.0-or-later ([LICENSE.md](LICENSE.md)). That license covers DeckyHub's own code only: the components below keep their own licenses and copyright notices.

This list covers what the release ZIP ships. React and `@decky/ui` are not in it: Decky Loader provides them at runtime. Build and test tools (Rollup, TypeScript, Prettier) are not shipped either.

## Built into `dist/*.js`

| Component | Use and terms |
| --- | --- |
| [`@decky/api`](https://github.com/SteamDeckHomebrew/loader-api) 1.1.3 | Calls to the Decky Loader backend. LGPL-2.1. DeckyHub's full source is public, with the exact version pinned in `pnpm-lock.yaml`, so you can rebuild the frontend against a modified `@decky/api` (`pnpm install && pnpm run build`). |
| [`react-icons`](https://github.com/react-icons/react-icons) 5.7.0 | MIT. |
| [Font Awesome Free](https://fontawesome.com) icons (the `fa` set, through `react-icons`) | The icons in the interface. Icons by Fonticons, Inc., licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). |
| [`qrcode-generator`](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4 | The pairing QR codes. MIT, Copyright (c) 2009 Kazuhiko Arase. |

## Shipped in `py_modules/deckyhub_vendor/`

Remote Install's Python libraries, pinned with hashes in [`requirements-remote.txt`](requirements-remote.txt). Each is installed from its official wheel, with its license files, including those of any native libraries the wheel bundles, in its `*.dist-info/` folder.

| Component | License |
| --- | --- |
| [aioquic](https://github.com/aiortc/aioquic) 1.10.0 | BSD-3-Clause |
| [pylsqpack](https://github.com/aiortc/pylsqpack) 1.2.1 | BSD-3-Clause |
| [cryptography](https://github.com/pyca/cryptography) 51.0.1 (its wheel includes OpenSSL) | Apache-2.0 or BSD-3-Clause; OpenSSL Apache-2.0 |
| [pyOpenSSL](https://github.com/pyca/pyopenssl) 26.5.1 | Apache-2.0 |
| [cffi](https://github.com/python-cffi/cffi) 2.1.1 | MIT |
| [pycparser](https://github.com/eliben/pycparser) 3.12 | BSD-3-Clause |
| [attrs](https://github.com/python-attrs/attrs) 26.1.0 | MIT |
| [service-identity](https://github.com/pyca/service-identity) 26.1.0 | MIT |
| [certifi](https://github.com/certifi/python-certifi) 2026.11.20 | MPL-2.0; source at the link |

When you change a dependency that ships, update this file in the same pull request.
