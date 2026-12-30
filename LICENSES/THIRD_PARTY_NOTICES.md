# Third-party notices

MoleculeForge bundles the components below. Each directory holds the licence text(s) as
published by the project at the shipped version; where a package ships none, the canonical
SPDX text is in `common/`. GPL-licensed code is not linked into any MoleculeForge binary:
the GCC runtime libraries used by the engines and by PySCF carry the GCC Runtime Library Exception
and the PyInstaller bootloader its own exception. LGPL components (xtb with dftd4, s-dftd3 and
tblite; Meeko; libquadmath; OpenMM's GPU platforms; s-dftd3's D3 data; cairo, in RDKit's Windows
build) run as separate processes or ship as replaceable files: Meeko as plain Python source in the
sidecar's `_internal/meeko/`, the D3 data as `_internal/mfcompute/qc/data/d3.npz`. Where the source
of MPL- or LGPL-licensed code is published is stated next to it. The sidecar's Python interpreter is
a python-build-standalone build of CPython: the libraries built into it are listed with the binaries
that carry them, and CPython's `license.rst` holds the licences of the code CPython itself includes.

## Compute sidecar (Python)

| Component | Version | Licence | Text |
|---|---|---|---|
| annotated-types | 0.8.0 | MIT | python/annotated-types-0.8.0/LICENSE |
| cclib | 1.8.1 | BSD License | python/cclib-1.8.1/LICENSE |
| charset-normalizer | 3.5.3 | MIT | python/charset-normalizer-3.5.3/LICENSE |
| gemmi | 0.7.5 | MPL-2.0 | python/gemmi-0.7.5/LICENSE.txt |
| geometric | 1.1.1 | LicenseRef-BSD-3-Clause-Non-AI (BSD-3-Clause plus a ban on use in AI training data) | python/geometric-1.1.1/LICENSE |
| h5py | 3.16.0 | BSD-3-Clause | python/h5py-3.16.0/LICENSE<br>python/h5py-3.16.0/license.txt<br>python/h5py-3.16.0/LICENSE.txt |
| meeko | 0.8.0 | LGPL-2.1 | python/meeko-0.8.0/LICENSE |
| MolSym | 1.3.1 | MIT | python/MolSym-1.3.1/LICENSE.txt |
| networkx | 3.7 | BSD-3-Clause | python/networkx-3.7/LICENSE.txt |
| numpy | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | python/numpy-2.5.5/LICENSE.txt<br>python/numpy-2.5.5/LICENSE.txt<br>python/numpy-2.5.5/COPYING<br>python/numpy-2.5.5/LICENSE<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.txt<br>python/numpy-2.5.5/LICENSE<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.md<br>python/numpy-2.5.5/LICENSE.txt<br>python/numpy-2.5.5/LICENSE<br>python/numpy-2.5.5/LICENSE.md |
| OpenMM | 8.6.1 | MIT AND LGPL-2.1 (CUDA/OpenCL platforms) | python/OpenMM-8.6.1/Licenses.txt<br>python/OpenMM-8.6.1/LGPL.txt |
| packaging | 26.3 | Apache-2.0 OR BSD-2-Clause | python/packaging-26.3/LICENSE<br>python/packaging-26.3/LICENSE.APACHE<br>python/packaging-26.3/LICENSE.BSD |
| periodictable | 2.1.0 | Public Domain | python/periodictable-2.1.0/LICENSE.txt |
| pillow | 13.0.0 | MIT-CMU | python/pillow-13.0.0/LICENSE |
| psutil | 7.2.2 | BSD-3-Clause | python/psutil-7.2.2/LICENSE |
| pyberny | 0.7.0 | MPL-2.0 | python/pyberny-0.7.0/LICENSE |
| pydantic | 2.14.4 | MIT | python/pydantic-2.14.4/LICENSE |
| pydantic_core | 2.50.5 | MIT | python/pydantic_core-2.50.5/LICENSE |
| pyparsing | 3.3.3 | MIT | python/pyparsing-3.3.3/LICENSE |
| pyscf | 2.15.0 | Apache-2.0 | python/pyscf-2.15.0/LICENSE<br>python/pyscf-2.15.0/NOTICE |
| rdkit | 2026.9.2 | BSD-3-Clause | python/rdkit-2026.9.2/LICENSE.md<br>python/rdkit-2026.9.2/license.txt |
| reportlab | 5.1.0 | BSD License | python/reportlab-5.1.0/LICENSE<br>python/reportlab-5.1.0/license.txt |
| scipy | 1.18.1 | BSD License | python/scipy-1.18.1/LICENSE.txt<br>python/scipy-1.18.1/LICENSE<br>python/scipy-1.18.1/LICENSE.md<br>python/scipy-1.18.1/LICENSE_DOP<br>python/scipy-1.18.1/COPYING_QHULL.txt |
| setuptools | 84.2.1 | MIT | python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE.APACHE<br>python/setuptools-84.2.1/LICENSE.BSD<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/LICENSE.txt<br>python/setuptools-84.2.1/LICENSE<br>python/setuptools-84.2.1/NOTICE<br>python/setuptools-84.2.1/NOTICE |
| six | 1.17.0 | MIT | python/six-1.17.0/LICENSE |
| typing-inspection | 0.4.5 | MIT | python/typing-inspection-0.4.5/LICENSE |
| typing_extensions | 4.16.0 | PSF-2.0 | python/typing_extensions-4.16.0/LICENSE |
| uharfbuzz | 0.57.0 | Apache License 2.0 | python/uharfbuzz-0.57.0/LICENSE |
| CPython | 3.12.16 | PSF-2.0 | python/CPython-3.12.16/LICENSE.txt<br>python/CPython-3.12.16/license.rst |
| PyInstaller-bootloader | 6.22.3 | GPL-2.0-or-later WITH Bootloader-exception | python/PyInstaller-bootloader-6.22.3/COPYING.txt |

## Libraries inside the sidecar's Python interpreter

| Component | Version | Licence | Used for | Text |
|---|---|---|---|---|
| OpenSSL | 3.5.10 | Apache-2.0 | in libpython3.12.so.1.0 | interpreter/OpenSSL-3.5.10/LICENSE.txt |
| SQLite | 3.54.1 | blessing | in libpython3.12.so.1.0 | interpreter/SQLite-3.54.1/LICENSE.md |
| zlib | 1.4 | Zlib | in libpython3.12.so.1.0 | interpreter/zlib-1.4/LICENSE |
| bzip2 | 1.0.8 | bzip2-1.0.6 | in libpython3.12.so.1.0 | interpreter/bzip2-1.0.8/LICENSE |
| XZ Utils (liblzma) | 5.8.4 | 0BSD | in libpython3.12.so.1.0 | interpreter/XZ_Utils_liblzma-5.8.4/COPYING<br>interpreter/XZ_Utils_liblzma-5.8.4/COPYING.0BSD |
| Expat | 2.11.0 | MIT | in libpython3.12.so.1.0 | interpreter/Expat-2.11.0/COPYING |
| libffi | 3.8.2 | MIT | in libpython3.12.so.1.0 | interpreter/libffi-3.8.2/LICENSE |
| mpdecimal (libmpdec) | 4.0.0 | BSD-2-Clause | in libpython3.12.so.1.0 | interpreter/mpdecimal_libmpdec-4.0.0/COPYRIGHT.txt |
| ncurses | 6.5 | X11 | in libpython3.12.so.1.0 | interpreter/ncurses-6.5/COPYING |
| libedit | 20260512-3.1 | BSD-3-Clause | in libpython3.12.so.1.0 | interpreter/libedit-20260512-3.1/COPYING |
| libuuid | 1.0.3 | BSD-3-Clause | in libpython3.12.so.1.0 | interpreter/libuuid-1.0.3/COPYING<br>interpreter/libuuid-1.0.3/source-headers.txt |
| GCC runtime libraries (libgcc, libatomic) | 15.2.0 | GPL-3.0-or-later WITH GCC-exception-3.1 | in libpython3.12.so.1.0, libpython3.so | interpreter/GCC_runtime_libraries_libgcc_libatomic-15.2.0/COPYING3<br>interpreter/GCC_runtime_libraries_libgcc_libatomic-15.2.0/COPYING.RUNTIME |

## Libraries inside the sidecar's Python packages

| Component | Version | Licence | Used for | Text |
|---|---|---|---|---|
| HDF5 | 2.0.0 | BSD-3-Clause | in h5py 3.16.0 (libhdf5, libhdf5_hl) | bundled/HDF5/LICENSE |
| libaec | 1.1.4 | BSD-2-Clause | in h5py 3.16.0 (libaec, libsz) | bundled/libaec/LICENSE.txt |
| GCC runtime libraries | not stated in the library | GPL-3.0-or-later WITH GCC-exception-3.1 AND LGPL-2.1-or-later (libquadmath) | in pyscf 2.15.0 (libgfortran, libgomp, libquadmath); source: https://gcc.gnu.org/ | bundled/GCC_runtime_libraries/COPYING3<br>bundled/GCC_runtime_libraries/COPYING.RUNTIME<br>bundled/GCC_runtime_libraries/COPYING.LIB |
| OpenBLAS | 0.3.3 | BSD-3-Clause | in pyscf 2.15.0 (libopenblas-r0) | bundled/OpenBLAS/LICENSE |
| XCFun | a89b783 | MPL-2.0 | in pyscf 2.15.0 (libxcfun); source: https://github.com/dftlibs/xcfun/tree/a89b783, with PySCF's patch (https://github.com/pyscf/pyscf/blob/v2.15.0/pyscf/lib/libxcfun.patch) | bundled/XCFun/LICENSE.md |
| libcint | 6.2.0 | BSD-2-Clause | in pyscf 2.15.0 (libcint) | bundled/libcint/LICENSE |
| libxc | 7.1.2 | MPL-2.0 | in pyscf 2.15.0 (libxc); source: https://gitlab.com/libxc/libxc/-/tree/7.1.2 | bundled/libxc/COPYING |
| Boost | 1.85.0 | BSL-1.0 | in rdkit 2026.9.2 (libboost_iostreams, libboost_numpy312, libboost_python312, libboost_random, libboost_regex, libboost_serialization, libboost_wserialization) | bundled/Boost/LICENSE_1_0.txt |
| bzip2 | 1.0.8 | bzip2-1.0.6 | in rdkit 2026.9.2 (libboost_iostreams) | bundled/bzip2/LICENSE |
| zlib | 1.3.2 | Zlib | in rdkit 2026.9.2 (libboost_iostreams) | bundled/zlib/LICENSE |
| HarfBuzz | 15.0.0 | MIT-Modern-Variant | in uharfbuzz 0.57.0 (_harfbuzz) | bundled/HarfBuzz/COPYING |

## User interface (npm)

| Component | Version | Licence | Text |
|---|---|---|---|
| @floating-ui/core | 1.8.0 | MIT | npm/_floating-ui_core-1.8.0/LICENSE |
| @floating-ui/dom | 1.8.0 | MIT | npm/_floating-ui_dom-1.8.0/LICENSE |
| @floating-ui/react-dom | 2.1.9 | MIT | npm/_floating-ui_react-dom-2.1.9/LICENSE |
| @floating-ui/utils | 0.2.12 | MIT | npm/_floating-ui_utils-0.2.12/LICENSE |
| @fontsource/ibm-plex-mono | 5.3.0 | OFL-1.1 | npm/_fontsource_ibm-plex-mono-5.3.0/LICENSE |
| @fontsource/ibm-plex-sans | 5.3.0 | OFL-1.1 | npm/_fontsource_ibm-plex-sans-5.3.0/LICENSE |
| @fontsource/ibm-plex-sans-thai | 5.3.0 | OFL-1.1 | npm/_fontsource_ibm-plex-sans-thai-5.3.0/LICENSE |
| @fontsource/mitr | 5.3.1 | OFL-1.1 | npm/_fontsource_mitr-5.3.1/LICENSE |
| @formatjs/ecma402-abstract | 2.3.6 | MIT | npm/_formatjs_ecma402-abstract-2.3.6/LICENSE.md |
| @formatjs/fast-memoize | 2.2.7 | MIT | npm/_formatjs_fast-memoize-2.2.7/LICENSE.md |
| @formatjs/icu-messageformat-parser | 2.11.4 | MIT | npm/_formatjs_icu-messageformat-parser-2.11.4/LICENSE.md |
| @formatjs/icu-skeleton-parser | 1.8.16 | MIT | npm/_formatjs_icu-skeleton-parser-1.8.16/LICENSE.md |
| @formatjs/intl-localematcher | 0.6.2 | MIT | npm/_formatjs_intl-localematcher-0.6.2/LICENSE.md |
| @radix-ui/number | 1.1.3 | MIT | npm/_radix-ui_number-1.1.3/LICENSE |
| @radix-ui/primitive | 1.2.0 | MIT | npm/_radix-ui_primitive-1.2.0/LICENSE |
| @radix-ui/react-arrow | 1.1.17 | MIT | npm/_radix-ui_react-arrow-1.1.17/LICENSE |
| @radix-ui/react-collection | 1.2.0 | MIT | npm/_radix-ui_react-collection-1.2.0/LICENSE |
| @radix-ui/react-compose-refs | 1.1.5 | MIT | npm/_radix-ui_react-compose-refs-1.1.5/LICENSE |
| @radix-ui/react-context | 1.3.0 | MIT | npm/_radix-ui_react-context-1.3.0/LICENSE |
| @radix-ui/react-dialog | 1.3.1 | MIT | npm/_radix-ui_react-dialog-1.3.1/LICENSE |
| @radix-ui/react-direction | 1.2.0 | MIT | npm/_radix-ui_react-direction-1.2.0/LICENSE |
| @radix-ui/react-dismissable-layer | 1.2.1 | MIT | npm/_radix-ui_react-dismissable-layer-1.2.1/LICENSE |
| @radix-ui/react-dropdown-menu | 2.2.1 | MIT | npm/_radix-ui_react-dropdown-menu-2.2.1/LICENSE |
| @radix-ui/react-focus-guards | 1.2.0 | MIT | npm/_radix-ui_react-focus-guards-1.2.0/LICENSE |
| @radix-ui/react-focus-scope | 1.3.1 | MIT | npm/_radix-ui_react-focus-scope-1.3.1/LICENSE |
| @radix-ui/react-id | 1.1.4 | MIT | npm/_radix-ui_react-id-1.1.4/LICENSE |
| @radix-ui/react-menu | 2.2.1 | MIT | npm/_radix-ui_react-menu-2.2.1/LICENSE |
| @radix-ui/react-popover | 1.3.1 | MIT | npm/_radix-ui_react-popover-1.3.1/LICENSE |
| @radix-ui/react-popper | 1.4.0 | MIT | npm/_radix-ui_react-popper-1.4.0/LICENSE |
| @radix-ui/react-portal | 1.2.0 | MIT | npm/_radix-ui_react-portal-1.2.0/LICENSE |
| @radix-ui/react-presence | 1.1.11 | MIT | npm/_radix-ui_react-presence-1.1.11/LICENSE |
| @radix-ui/react-primitive | 2.2.0 | MIT | npm/_radix-ui_react-primitive-2.2.0/LICENSE |
| @radix-ui/react-roving-focus | 1.2.1 | MIT | npm/_radix-ui_react-roving-focus-1.2.1/LICENSE |
| @radix-ui/react-scroll-area | 1.4.0 | MIT | npm/_radix-ui_react-scroll-area-1.4.0/LICENSE |
| @radix-ui/react-select | 2.4.1 | MIT | npm/_radix-ui_react-select-2.4.1/LICENSE |
| @radix-ui/react-slot | 1.5.0 | MIT | npm/_radix-ui_react-slot-1.5.0/LICENSE |
| @radix-ui/react-switch | 1.4.1 | MIT | npm/_radix-ui_react-switch-1.4.1/LICENSE |
| @radix-ui/react-tabs | 1.2.1 | MIT | npm/_radix-ui_react-tabs-1.2.1/LICENSE |
| @radix-ui/react-toggle | 1.2.1 | MIT | npm/_radix-ui_react-toggle-1.2.1/LICENSE |
| @radix-ui/react-toggle-group | 1.2.1 | MIT | npm/_radix-ui_react-toggle-group-1.2.1/LICENSE |
| @radix-ui/react-tooltip | 1.4.1 | MIT | npm/_radix-ui_react-tooltip-1.4.1/LICENSE |
| @radix-ui/react-use-callback-ref | 1.1.5 | MIT | npm/_radix-ui_react-use-callback-ref-1.1.5/LICENSE |
| @radix-ui/react-use-controllable-state | 1.3.0 | MIT | npm/_radix-ui_react-use-controllable-state-1.3.0/LICENSE |
| @radix-ui/react-use-effect-event | 0.0.5 | MIT | npm/_radix-ui_react-use-effect-event-0.0.5/LICENSE |
| @radix-ui/react-use-is-hydrated | 0.1.3 | MIT | npm/_radix-ui_react-use-is-hydrated-0.1.3/LICENSE |
| @radix-ui/react-use-layout-effect | 1.1.4 | MIT | npm/_radix-ui_react-use-layout-effect-1.1.4/LICENSE |
| @radix-ui/react-use-rect | 1.1.4 | MIT | npm/_radix-ui_react-use-rect-1.1.4/LICENSE |
| @radix-ui/react-use-size | 1.1.5 | MIT | npm/_radix-ui_react-use-size-1.1.5/LICENSE |
| @radix-ui/react-visually-hidden | 1.2.13 | MIT | npm/_radix-ui_react-visually-hidden-1.2.13/LICENSE |
| @radix-ui/rect | 1.1.3 | MIT | npm/_radix-ui_rect-1.1.3/LICENSE |
| @rdkit/rdkit | 2026.9.2 | BSD-3-Clause | npm/_rdkit_rdkit-2026.9.2/license.txt |
| @tauri-apps/api | 2.12.5 | Apache-2.0 OR MIT | npm/_tauri-apps_api-2.12.5/LICENSE-MIT<br>npm/_tauri-apps_api-2.12.5/LICENSE-APACHE-2.0 |
| @types/prop-types | 15.7.15 | MIT | npm/_types_prop-types-15.7.15/LICENSE |
| @types/react | 18.3.31 | MIT | npm/_types_react-18.3.31/LICENSE |
| @types/react-dom | 18.3.7 | MIT | npm/_types_react-dom-18.3.7/LICENSE |
| @types/trusted-types | 2.0.7 | MIT | npm/_types_trusted-types-2.0.7/LICENSE |
| aria-hidden | 1.2.6 | MIT | npm/aria-hidden-1.2.6/LICENSE |
| cmdk | 1.1.1 | MIT | npm/cmdk-1.1.1/LICENSE.md |
| csstype | 3.2.4 | MIT | npm/csstype-3.2.4/LICENSE |
| decimal.js | 10.6.0 | MIT | npm/decimal.js-10.6.0/LICENCE.md |
| detect-node-es | 1.1.0 | MIT | npm/detect-node-es-1.1.0/LICENSE |
| dompurify | 3.5.0 | (MPL-2.0 OR Apache-2.0) | npm/dompurify-3.5.0/LICENSE-MPL<br>npm/dompurify-3.5.0/LICENSE |
| framer-motion | 11.18.2 | MIT | npm/framer-motion-11.18.2/LICENSE.md |
| get-nonce | 1.0.1 | MIT | npm/get-nonce-1.0.1/LICENSE |
| html-parse-stringify | 4.0.1 | MIT | npm/html-parse-stringify-4.0.1/LICENSE |
| i18next | 27.2.6 | MIT | npm/i18next-27.2.6/LICENSE |
| i18next-icu | 2.7.1 | MIT | npm/i18next-icu-2.7.1/LICENSE |
| intl-messageformat | 10.7.18 | BSD-3-Clause | npm/intl-messageformat-10.7.18/LICENSE.md |
| js-tokens | 4.0.0 | MIT | npm/js-tokens-4.0.0/LICENSE |
| loose-envify | 1.4.0 | MIT | npm/loose-envify-1.4.0/LICENSE |
| lucide-react | 0.460.0 | ISC | npm/lucide-react-0.460.0/LICENSE |
| marked | 15.0.12 | MIT | npm/marked-15.0.12/LICENSE.md |
| motion-dom | 11.18.1 | MIT | npm/motion-dom-11.18.1/LICENSE.md |
| motion-utils | 11.18.1 | MIT | npm/motion-utils-11.18.1/LICENSE.md |
| openchemlib | 9.26.0 | BSD-3-Clause | npm/openchemlib-9.26.0/LICENSE |
| react | 18.3.1 | MIT | npm/react-18.3.1/LICENSE |
| react-dom | 18.3.1 | MIT | npm/react-dom-18.3.1/LICENSE |
| react-i18next | 18.0.3 | MIT | npm/react-i18next-18.0.3/LICENSE |
| react-remove-scroll | 2.7.2 | MIT | npm/react-remove-scroll-2.7.2/LICENSE |
| react-remove-scroll-bar | 2.3.8 | MIT | common/MIT.txt |
| react-style-singleton | 2.2.3 | MIT | npm/react-style-singleton-2.2.3/LICENSE |
| scheduler | 0.23.2 | MIT | npm/scheduler-0.23.2/LICENSE |
| three | 0.170.0 | MIT | npm/three-0.170.0/LICENSE |
| tslib | 2.9.1 | 0BSD | npm/tslib-2.9.1/LICENSE.txt |
| typescript | 5.9.3 | Apache-2.0 | npm/typescript-5.9.3/LICENSE.txt |
| use-callback-ref | 1.3.3 | MIT | npm/use-callback-ref-1.3.3/LICENSE |
| use-sidecar | 1.1.3 | MIT | npm/use-sidecar-1.1.3/LICENSE |
| zod | 4.6.7 | MIT | npm/zod-4.6.7/LICENSE |
| zustand | 5.1.0 | MIT | npm/zustand-5.1.0/LICENSE |

## Game server (npm; run by whoever hosts the game, not shipped in any app)

| Component | Version | Licence | Text |
|---|---|---|---|
| @ioredis/commands | 1.10.0 | MIT | server/_ioredis_commands-1.10.0/LICENSE |
| @node-rs/argon2 | 2.2.2 | MIT | server/_node-rs_argon2-2.2.2/LICENSE |
| @node-rs/argon2-linux-x64-gnu | 2.2.2 | MIT | server/_node-rs_argon2-linux-x64-gnu-2.2.2/LICENSE |
| cluster-key-slot | 1.1.1 | Apache-2.0 | server/cluster-key-slot-1.1.1/LICENSE |
| debug | 4.4.3 | MIT | server/debug-4.4.3/LICENSE |
| denque | 2.1.0 | Apache-2.0 | server/denque-2.1.0/LICENSE |
| ioredis | 5.11.1 | MIT | server/ioredis-5.11.1/LICENSE |
| jose | 6.3.1 | MIT | server/jose-6.3.1/LICENSE.md |
| ms | 2.1.3 | MIT | server/ms-2.1.3/license.md |
| nodemailer | 10.6.7 | MIT-0 | server/nodemailer-10.6.7/LICENSE |
| pg | 8.23.1 | MIT | server/pg-8.23.1/LICENSE |
| pg-cloudflare | 1.4.1 | MIT | server/pg-cloudflare-1.4.1/LICENSE |
| pg-connection-string | 2.14.1 | MIT | server/pg-connection-string-2.14.1/LICENSE |
| pg-int8 | 1.0.1 | ISC | server/pg-int8-1.0.1/LICENSE |
| pg-pool | 3.14.0 | MIT | server/pg-pool-3.14.0/LICENSE |
| pg-protocol | 1.16.1 | MIT | server/pg-protocol-1.16.1/LICENSE |
| pg-types | 2.2.0 | MIT | common/MIT.txt |
| pgpass | 1.0.5 | MIT | common/MIT.txt |
| postgres-array | 2.0.0 | MIT | server/postgres-array-2.0.0/license |
| postgres-bytea | 1.0.1 | MIT | server/postgres-bytea-1.0.1/license |
| postgres-date | 1.0.7 | MIT | server/postgres-date-1.0.7/license |
| postgres-interval | 1.2.0 | MIT | server/postgres-interval-1.2.0/license |
| redis-errors | 1.2.0 | MIT | server/redis-errors-1.2.0/LICENSE |
| redis-parser | 3.0.0 | MIT | server/redis-parser-3.0.0/LICENSE |
| split2 | 4.2.0 | ISC | server/split2-4.2.0/LICENSE |
| standard-as-callback | 2.1.0 | MIT | server/standard-as-callback-2.1.0/LICENSE |
| xtend | 4.0.2 | MIT | server/xtend-4.0.2/LICENSE |

## Desktop shell (Rust)

| Component | Version | Licence | Text |
|---|---|---|---|
| adler2 | 2.0.1 | 0BSD OR MIT OR Apache-2.0 | rust/adler2-2.0.1/LICENSE-APACHE<br>rust/adler2-2.0.1/LICENSE-MIT<br>rust/adler2-2.0.1/LICENSE-0BSD |
| aho-corasick | 1.1.5 | Unlicense OR MIT | rust/aho-corasick-1.1.5/COPYING<br>rust/aho-corasick-1.1.5/UNLICENSE<br>rust/aho-corasick-1.1.5/LICENSE-MIT |
| alloc-no-stdlib | 3.0.0 | BSD-3-Clause | rust/alloc-no-stdlib-3.0.0/LICENSE |
| alloc-stdlib | 0.3.0 | BSD-3-Clause | common/BSD-3-Clause.txt |
| android_system_properties | 0.1.6 | MIT OR Apache-2.0 | rust/android_system_properties-0.1.6/LICENSE-APACHE<br>rust/android_system_properties-0.1.6/LICENSE-MIT |
| anyhow | 1.0.105 | MIT OR Apache-2.0 | rust/anyhow-1.0.105/LICENSE-APACHE<br>rust/anyhow-1.0.105/LICENSE-MIT |
| atk | 0.18.2 | MIT | rust/atk-0.18.2/COPYRIGHT<br>rust/atk-0.18.2/LICENSE |
| atk-sys | 0.18.2 | MIT | rust/atk-sys-0.18.2/LICENSE |
| atomic-waker | 1.1.2 | Apache-2.0 OR MIT | rust/atomic-waker-1.1.2/LICENSE-APACHE<br>rust/atomic-waker-1.1.2/LICENSE-THIRD-PARTY<br>rust/atomic-waker-1.1.2/LICENSE-MIT |
| autocfg | 1.5.1 | Apache-2.0 OR MIT | rust/autocfg-1.5.1/LICENSE-APACHE<br>rust/autocfg-1.5.1/LICENSE-MIT |
| base64 | 0.21.7 | MIT OR Apache-2.0 | rust/base64-0.21.7/LICENSE-APACHE<br>rust/base64-0.21.7/LICENSE-MIT |
| base64 | 0.23.1 | MIT OR Apache-2.0 | rust/base64-0.23.1/LICENSE-APACHE<br>rust/base64-0.23.1/LICENSE-MIT |
| bit-set | 0.11.1 | Apache-2.0 OR MIT | rust/bit-set-0.11.1/LICENSE-APACHE<br>rust/bit-set-0.11.1/LICENSE-MIT |
| bit-set | 0.8.0 | Apache-2.0 OR MIT | rust/bit-set-0.8.0/LICENSE-APACHE<br>rust/bit-set-0.8.0/LICENSE-MIT |
| bit-vec | 0.10.2 | Apache-2.0 OR MIT | rust/bit-vec-0.10.2/LICENSE-APACHE<br>rust/bit-vec-0.10.2/LICENSE-MIT |
| bit-vec | 0.8.0 | Apache-2.0 OR MIT | rust/bit-vec-0.8.0/LICENSE-APACHE<br>rust/bit-vec-0.8.0/LICENSE-MIT |
| bitflags | 1.3.2 | MIT/Apache-2.0 | rust/bitflags-1.3.2/LICENSE-APACHE<br>rust/bitflags-1.3.2/LICENSE-MIT |
| bitflags | 2.13.2 | MIT OR Apache-2.0 | rust/bitflags-2.13.2/LICENSE-APACHE<br>rust/bitflags-2.13.2/LICENSE-MIT |
| block-buffer | 0.10.4 | MIT OR Apache-2.0 | rust/block-buffer-0.10.4/LICENSE-APACHE<br>rust/block-buffer-0.10.4/LICENSE-MIT |
| block-buffer | 0.12.1 | MIT OR Apache-2.0 | rust/block-buffer-0.12.1/LICENSE-APACHE<br>rust/block-buffer-0.12.1/LICENSE-MIT |
| block2 | 0.6.2 | MIT | common/MIT.txt |
| brotli | 9.1.3 | BSD-3-Clause AND MIT | rust/brotli-9.1.3/LICENSE.MIT<br>rust/brotli-9.1.3/LICENSE.BSD-3-Clause |
| brotli-decompressor | 6.3.2 | BSD-3-Clause/MIT | rust/brotli-decompressor-6.3.2/LICENSE |
| bs58 | 0.5.1 | MIT/Apache-2.0 | rust/bs58-0.5.1/LICENSE-APACHE<br>rust/bs58-0.5.1/LICENSE-MIT |
| bumpalo | 3.20.4 | MIT OR Apache-2.0 | rust/bumpalo-3.20.4/LICENSE-APACHE<br>rust/bumpalo-3.20.4/LICENSE-MIT |
| bytemuck | 1.25.2 | Zlib OR Apache-2.0 OR MIT | rust/bytemuck-1.25.2/LICENSE-APACHE<br>rust/bytemuck-1.25.2/LICENSE-ZLIB<br>rust/bytemuck-1.25.2/LICENSE-MIT |
| byteorder | 1.5.0 | Unlicense OR MIT | rust/byteorder-1.5.0/COPYING<br>rust/byteorder-1.5.0/UNLICENSE<br>rust/byteorder-1.5.0/LICENSE-MIT |
| bytes | 1.12.2 | MIT | rust/bytes-1.12.2/LICENSE |
| cairo-rs | 0.18.5 | MIT | rust/cairo-rs-0.18.5/COPYRIGHT<br>rust/cairo-rs-0.18.5/LICENSE |
| cairo-sys-rs | 0.18.2 | MIT | rust/cairo-sys-rs-0.18.2/LICENSE |
| camino | 1.2.6 | MIT OR Apache-2.0 | rust/camino-1.2.6/LICENSE-APACHE<br>rust/camino-1.2.6/LICENSE-MIT |
| cargo-platform | 0.1.9 | MIT OR Apache-2.0 | rust/cargo-platform-0.1.9/LICENSE-APACHE<br>rust/cargo-platform-0.1.9/LICENSE-MIT |
| cargo_metadata | 0.19.2 | MIT | rust/cargo_metadata-0.19.2/LICENSE-MIT |
| cargo_toml | 1.0.1 | Apache-2.0 OR MIT | rust/cargo_toml-1.0.1/LICENSE |
| cc | 1.11.3 | MIT OR Apache-2.0 | rust/cc-1.11.3/LICENSE-APACHE<br>rust/cc-1.11.3/LICENSE-MIT |
| cesu8 | 1.1.0 | Apache-2.0/MIT | rust/cesu8-1.1.0/COPYRIGHT-RUST.txt |
| cfb | 0.14.0 | MIT | rust/cfb-0.14.0/LICENSE |
| cfg-expr | 0.15.8 | MIT OR Apache-2.0 | rust/cfg-expr-0.15.8/LICENSE-APACHE<br>rust/cfg-expr-0.15.8/LICENSE-MIT |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 | rust/cfg-if-1.0.5/LICENSE-APACHE<br>rust/cfg-if-1.0.5/LICENSE-MIT |
| chrono | 0.4.45 | MIT OR Apache-2.0 | rust/chrono-0.4.45/LICENSE.txt |
| combine | 4.6.9 | MIT | rust/combine-4.6.9/LICENSE |
| const-oid | 0.10.3 | Apache-2.0 OR MIT | rust/const-oid-0.10.3/LICENSE-APACHE<br>rust/const-oid-0.10.3/LICENSE-MIT |
| cookie | 0.18.3 | MIT OR Apache-2.0 | rust/cookie-0.18.3/LICENSE-APACHE<br>rust/cookie-0.18.3/LICENSE-MIT |
| core-foundation | 0.10.1 | MIT OR Apache-2.0 | rust/core-foundation-0.10.1/LICENSE-APACHE<br>rust/core-foundation-0.10.1/LICENSE-MIT |
| core-foundation-sys | 0.8.7 | MIT OR Apache-2.0 | rust/core-foundation-sys-0.8.7/LICENSE-APACHE<br>rust/core-foundation-sys-0.8.7/LICENSE-MIT |
| core-graphics | 0.25.0 | MIT OR Apache-2.0 | rust/core-graphics-0.25.0/LICENSE-APACHE<br>rust/core-graphics-0.25.0/COPYRIGHT<br>rust/core-graphics-0.25.0/LICENSE-MIT |
| core-graphics-types | 0.2.0 | MIT OR Apache-2.0 | rust/core-graphics-types-0.2.0/LICENSE-APACHE<br>rust/core-graphics-types-0.2.0/LICENSE-MIT |
| cpufeatures | 0.2.17 | MIT OR Apache-2.0 | rust/cpufeatures-0.2.17/LICENSE-APACHE<br>rust/cpufeatures-0.2.17/LICENSE-MIT |
| cpufeatures | 0.3.1 | MIT OR Apache-2.0 | rust/cpufeatures-0.3.1/LICENSE-APACHE<br>rust/cpufeatures-0.3.1/LICENSE-MIT |
| crc32fast | 1.5.5 | MIT OR Apache-2.0 | rust/crc32fast-1.5.5/LICENSE-APACHE<br>rust/crc32fast-1.5.5/LICENSE-MIT |
| crossbeam-channel | 0.5.17 | MIT OR Apache-2.0 | rust/crossbeam-channel-0.5.17/LICENSE-APACHE<br>rust/crossbeam-channel-0.5.17/LICENSE-THIRD-PARTY<br>rust/crossbeam-channel-0.5.17/LICENSE-MIT |
| crossbeam-utils | 0.8.23 | MIT OR Apache-2.0 | rust/crossbeam-utils-0.8.23/LICENSE-APACHE<br>rust/crossbeam-utils-0.8.23/LICENSE-MIT |
| crypto-common | 0.1.7 | MIT OR Apache-2.0 | rust/crypto-common-0.1.7/LICENSE-APACHE<br>rust/crypto-common-0.1.7/LICENSE-MIT |
| crypto-common | 0.2.2 | MIT OR Apache-2.0 | rust/crypto-common-0.2.2/LICENSE-APACHE<br>rust/crypto-common-0.2.2/LICENSE-MIT |
| cssparser | 0.37.0 | MPL-2.0 | rust/cssparser-0.37.0/LICENSE |
| cssparser | 0.38.0 | MPL-2.0 | rust/cssparser-0.38.0/LICENSE |
| cssparser-macros | 0.7.1 | MPL-2.0 | rust/cssparser-macros-0.7.1/LICENSE |
| ctor | 1.0.14 | Apache-2.0 OR MIT | rust/ctor-1.0.14/LICENSE-APACHE<br>rust/ctor-1.0.14/LICENSE-MIT |
| darling | 0.24.1 | MIT | rust/darling-0.24.1/LICENSE |
| darling_core | 0.24.1 | MIT | rust/darling_core-0.24.1/LICENSE |
| darling_macro | 0.24.1 | MIT | rust/darling_macro-0.24.1/LICENSE |
| dbus | 0.9.12 | Apache-2.0/MIT | rust/dbus-0.9.12/LICENSE-APACHE<br>rust/dbus-0.9.12/LICENSE-MIT |
| deranged | 0.5.9 | MIT OR Apache-2.0 | rust/deranged-0.5.9/LICENSE-Apache<br>rust/deranged-0.5.9/LICENSE-MIT |
| derive_more | 2.1.1 | MIT | rust/derive_more-2.1.1/LICENSE |
| derive_more-impl | 2.1.1 | MIT | rust/derive_more-impl-2.1.1/LICENSE |
| digest | 0.10.7 | MIT OR Apache-2.0 | rust/digest-0.10.7/LICENSE-APACHE<br>rust/digest-0.10.7/LICENSE-MIT |
| digest | 0.11.3 | MIT OR Apache-2.0 | rust/digest-0.11.3/LICENSE-APACHE<br>rust/digest-0.11.3/LICENSE-MIT |
| dirs | 7.0.0 | MIT OR Apache-2.0 | rust/dirs-7.0.0/LICENSE-APACHE<br>rust/dirs-7.0.0/LICENSE-MIT |
| dirs-sys | 0.5.0 | MIT OR Apache-2.0 | rust/dirs-sys-0.5.0/LICENSE-APACHE<br>rust/dirs-sys-0.5.0/LICENSE-MIT |
| dispatch2 | 0.3.1 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| displaydoc | 0.2.7 | MIT OR Apache-2.0 | rust/displaydoc-0.2.7/LICENSE-APACHE<br>rust/displaydoc-0.2.7/LICENSE-MIT |
| dlopen2 | 0.8.2 | MIT | common/MIT.txt |
| dlopen2_derive | 0.4.3 | MIT | common/MIT.txt |
| dom_query | 0.28.0 | MIT | rust/dom_query-0.28.0/LICENSE |
| dom_query | 0.29.0 | MIT | rust/dom_query-0.29.0/LICENSE |
| dpi | 0.1.2 | Apache-2.0 AND MIT | rust/dpi-0.1.2/LICENSE-LIBM-MIT<br>rust/dpi-0.1.2/LICENSE |
| dtoa | 1.0.11 | MIT OR Apache-2.0 | rust/dtoa-1.0.11/LICENSE-APACHE<br>rust/dtoa-1.0.11/LICENSE-MIT |
| dtoa-short | 0.3.5 | MPL-2.0 | rust/dtoa-short-0.3.5/LICENSE |
| dunce | 1.0.5 | CC0-1.0 OR MIT-0 OR Apache-2.0 | rust/dunce-1.0.5/LICENSE |
| dyn-clone | 1.0.20 | MIT OR Apache-2.0 | rust/dyn-clone-1.0.20/LICENSE-APACHE<br>rust/dyn-clone-1.0.20/LICENSE-MIT |
| embed-resource | 3.0.12 | MIT | rust/embed-resource-3.0.12/LICENSE |
| embed_plist | 1.2.2 | MIT OR Apache-2.0 | rust/embed_plist-1.2.2/LICENSE-APACHE<br>rust/embed_plist-1.2.2/LICENSE-MIT |
| equivalent | 1.0.3 | Apache-2.0 OR MIT | rust/equivalent-1.0.3/LICENSE-APACHE<br>rust/equivalent-1.0.3/LICENSE-MIT |
| erased-serde | 0.4.11 | MIT OR Apache-2.0 | rust/erased-serde-0.4.11/LICENSE-APACHE<br>rust/erased-serde-0.4.11/LICENSE-MIT |
| fastrand | 2.5.0 | Apache-2.0 OR MIT | rust/fastrand-2.5.0/LICENSE-APACHE<br>rust/fastrand-2.5.0/LICENSE-MIT |
| fdeflate | 0.3.7 | MIT OR Apache-2.0 | rust/fdeflate-0.3.7/LICENSE-APACHE<br>rust/fdeflate-0.3.7/LICENSE-MIT |
| field-offset | 0.3.6 | MIT OR Apache-2.0 | rust/field-offset-0.3.6/LICENSE-APACHE<br>rust/field-offset-0.3.6/LICENSE-MIT |
| find-msvc-tools | 0.1.15 | MIT OR Apache-2.0 | rust/find-msvc-tools-0.1.15/LICENSE-APACHE<br>rust/find-msvc-tools-0.1.15/LICENSE-MIT |
| flate2 | 1.1.11 | MIT OR Apache-2.0 | rust/flate2-1.1.11/LICENSE-APACHE<br>rust/flate2-1.1.11/LICENSE-MIT |
| fnv | 1.0.7 | Apache-2.0 / MIT | rust/fnv-1.0.7/LICENSE-APACHE<br>rust/fnv-1.0.7/LICENSE-MIT |
| foldhash | 0.2.0 | Zlib | rust/foldhash-0.2.0/LICENSE |
| foreign-types | 0.5.0 | MIT/Apache-2.0 | rust/foreign-types-0.5.0/LICENSE-APACHE<br>rust/foreign-types-0.5.0/LICENSE-MIT |
| foreign-types-macros | 0.2.4 | MIT/Apache-2.0 | rust/foreign-types-macros-0.2.4/LICENSE-APACHE<br>rust/foreign-types-macros-0.2.4/LICENSE-MIT |
| foreign-types-shared | 0.3.1 | MIT/Apache-2.0 | rust/foreign-types-shared-0.3.1/LICENSE-APACHE<br>rust/foreign-types-shared-0.3.1/LICENSE-MIT |
| form_urlencoded | 1.2.3 | MIT OR Apache-2.0 | rust/form_urlencoded-1.2.3/LICENSE-APACHE<br>rust/form_urlencoded-1.2.3/LICENSE-MIT |
| futures-channel | 0.3.34 | MIT OR Apache-2.0 | rust/futures-channel-0.3.34/LICENSE-APACHE<br>rust/futures-channel-0.3.34/LICENSE-MIT |
| futures-core | 0.3.34 | MIT OR Apache-2.0 | rust/futures-core-0.3.34/LICENSE-APACHE<br>rust/futures-core-0.3.34/LICENSE-MIT |
| futures-executor | 0.3.34 | MIT OR Apache-2.0 | rust/futures-executor-0.3.34/LICENSE-APACHE<br>rust/futures-executor-0.3.34/LICENSE-MIT |
| futures-io | 0.3.34 | MIT OR Apache-2.0 | rust/futures-io-0.3.34/LICENSE-APACHE<br>rust/futures-io-0.3.34/LICENSE-MIT |
| futures-macro | 0.3.34 | MIT OR Apache-2.0 | rust/futures-macro-0.3.34/LICENSE-APACHE<br>rust/futures-macro-0.3.34/LICENSE-MIT |
| futures-sink | 0.3.34 | MIT OR Apache-2.0 | rust/futures-sink-0.3.34/LICENSE-APACHE<br>rust/futures-sink-0.3.34/LICENSE-MIT |
| futures-task | 0.3.34 | MIT OR Apache-2.0 | rust/futures-task-0.3.34/LICENSE-APACHE<br>rust/futures-task-0.3.34/LICENSE-MIT |
| futures-util | 0.3.34 | MIT OR Apache-2.0 | rust/futures-util-0.3.34/LICENSE-APACHE<br>rust/futures-util-0.3.34/LICENSE-MIT |
| gdk | 0.18.2 | MIT | rust/gdk-0.18.2/COPYRIGHT<br>rust/gdk-0.18.2/LICENSE |
| gdk-pixbuf | 0.18.5 | MIT | rust/gdk-pixbuf-0.18.5/COPYRIGHT<br>rust/gdk-pixbuf-0.18.5/LICENSE |
| gdk-pixbuf-sys | 0.18.0 | MIT | rust/gdk-pixbuf-sys-0.18.0/LICENSE |
| gdk-sys | 0.18.2 | MIT | rust/gdk-sys-0.18.2/LICENSE |
| gdkwayland-sys | 0.18.2 | MIT | rust/gdkwayland-sys-0.18.2/LICENSE |
| gdkx11 | 0.18.2 | MIT | rust/gdkx11-0.18.2/COPYRIGHT<br>rust/gdkx11-0.18.2/LICENSE |
| gdkx11-sys | 0.18.2 | MIT | rust/gdkx11-sys-0.18.2/LICENSE |
| generic-array | 0.14.7 | MIT | rust/generic-array-0.14.7/LICENSE |
| getrandom | 0.3.4 | MIT OR Apache-2.0 | rust/getrandom-0.3.4/LICENSE-APACHE<br>rust/getrandom-0.3.4/LICENSE-MIT |
| getrandom | 0.4.3 | MIT OR Apache-2.0 | rust/getrandom-0.4.3/LICENSE-APACHE<br>rust/getrandom-0.4.3/LICENSE-MIT |
| gio | 0.18.4 | MIT | rust/gio-0.18.4/COPYRIGHT<br>rust/gio-0.18.4/LICENSE |
| gio-sys | 0.18.1 | MIT | rust/gio-sys-0.18.1/LICENSE |
| glib | 0.18.5 | MIT | rust/glib-0.18.5/COPYRIGHT<br>rust/glib-0.18.5/LICENSE |
| glib-macros | 0.18.5 | MIT | rust/glib-macros-0.18.5/COPYRIGHT<br>rust/glib-macros-0.18.5/LICENSE |
| glib-sys | 0.18.1 | MIT | rust/glib-sys-0.18.1/LICENSE |
| glob | 0.3.4 | MIT OR Apache-2.0 | rust/glob-0.3.4/LICENSE-APACHE<br>rust/glob-0.3.4/LICENSE-MIT |
| gobject-sys | 0.18.0 | MIT | rust/gobject-sys-0.18.0/LICENSE |
| gtk | 0.18.2 | MIT | rust/gtk-0.18.2/COPYRIGHT<br>rust/gtk-0.18.2/LICENSE |
| gtk-sys | 0.18.2 | MIT | rust/gtk-sys-0.18.2/LICENSE |
| gtk3-macros | 0.18.2 | MIT | rust/gtk3-macros-0.18.2/COPYRIGHT<br>rust/gtk3-macros-0.18.2/LICENSE |
| hashbrown | 0.12.3 | MIT OR Apache-2.0 | rust/hashbrown-0.12.3/LICENSE-APACHE<br>rust/hashbrown-0.12.3/LICENSE-MIT |
| hashbrown | 0.17.2 | MIT OR Apache-2.0 | rust/hashbrown-0.17.2/LICENSE-APACHE<br>rust/hashbrown-0.17.2/LICENSE-MIT |
| heck | 0.4.1 | MIT OR Apache-2.0 | rust/heck-0.4.1/LICENSE-APACHE<br>rust/heck-0.4.1/LICENSE-MIT |
| heck | 0.5.0 | MIT OR Apache-2.0 | rust/heck-0.5.0/LICENSE-APACHE<br>rust/heck-0.5.0/LICENSE-MIT |
| hex | 0.4.3 | MIT OR Apache-2.0 | rust/hex-0.4.3/LICENSE-APACHE<br>rust/hex-0.4.3/LICENSE-MIT |
| html5ever | 0.39.0 | MIT OR Apache-2.0 | rust/html5ever-0.39.0/LICENSE-APACHE<br>rust/html5ever-0.39.0/LICENSE-MIT |
| html5ever | 0.40.1 | MIT OR Apache-2.0 | rust/html5ever-0.40.1/LICENSE-APACHE<br>rust/html5ever-0.40.1/LICENSE-MIT |
| http | 1.5.0 | MIT OR Apache-2.0 | rust/http-1.5.0/LICENSE-APACHE<br>rust/http-1.5.0/LICENSE-MIT |
| http-body | 1.1.0 | MIT | rust/http-body-1.1.0/LICENSE |
| http-body-util | 0.1.5 | MIT | rust/http-body-util-0.1.5/LICENSE |
| httparse | 1.10.1 | MIT OR Apache-2.0 | rust/httparse-1.10.1/LICENSE-APACHE<br>rust/httparse-1.10.1/LICENSE-MIT |
| hybrid-array | 0.4.15 | MIT OR Apache-2.0 | rust/hybrid-array-0.4.15/LICENSE-APACHE<br>rust/hybrid-array-0.4.15/LICENSE-MIT |
| hyper | 1.12.0 | MIT | rust/hyper-1.12.0/LICENSE |
| hyper-util | 0.1.21 | MIT | rust/hyper-util-0.1.21/LICENSE |
| iana-time-zone | 0.1.65 | MIT OR Apache-2.0 | rust/iana-time-zone-0.1.65/LICENSE-APACHE<br>rust/iana-time-zone-0.1.65/LICENSE-MIT |
| iana-time-zone-haiku | 0.1.2 | MIT OR Apache-2.0 | rust/iana-time-zone-haiku-0.1.2/LICENSE-APACHE<br>rust/iana-time-zone-haiku-0.1.2/LICENSE-MIT |
| ico | 0.6.0 | MIT | rust/ico-0.6.0/LICENSE |
| icu_collections | 2.4.0 | Unicode-3.0 | rust/icu_collections-2.4.0/LICENSE |
| icu_locale_core | 2.4.0 | Unicode-3.0 | rust/icu_locale_core-2.4.0/LICENSE |
| icu_normalizer | 2.4.0 | Unicode-3.0 | rust/icu_normalizer-2.4.0/LICENSE |
| icu_normalizer_data | 2.4.0 | Unicode-3.0 | rust/icu_normalizer_data-2.4.0/LICENSE |
| icu_properties | 2.4.0 | Unicode-3.0 | rust/icu_properties-2.4.0/LICENSE |
| icu_properties_data | 2.4.0 | Unicode-3.0 | rust/icu_properties_data-2.4.0/LICENSE |
| icu_provider | 2.4.0 | Unicode-3.0 | rust/icu_provider-2.4.0/LICENSE |
| ident_case | 1.0.1 | MIT/Apache-2.0 | rust/ident_case-1.0.1/LICENSE |
| idna | 1.1.0 | MIT OR Apache-2.0 | rust/idna-1.1.0/LICENSE-APACHE<br>rust/idna-1.1.0/LICENSE-MIT |
| idna_adapter | 1.2.2 | Apache-2.0 OR MIT | rust/idna_adapter-1.2.2/LICENSE-APACHE<br>rust/idna_adapter-1.2.2/LICENSE-MIT |
| indexmap | 1.9.3 | Apache-2.0 OR MIT | rust/indexmap-1.9.3/LICENSE-APACHE<br>rust/indexmap-1.9.3/LICENSE-MIT |
| indexmap | 2.14.2 | Apache-2.0 OR MIT | rust/indexmap-2.14.2/LICENSE-APACHE<br>rust/indexmap-2.14.2/LICENSE-MIT |
| infer | 0.22.0 | MIT | rust/infer-0.22.0/LICENSE |
| ipnet | 2.12.2 | MIT OR Apache-2.0 | rust/ipnet-2.12.2/LICENSE-APACHE<br>rust/ipnet-2.12.2/LICENSE-MIT |
| itoa | 1.0.19 | MIT OR Apache-2.0 | rust/itoa-1.0.19/LICENSE-APACHE<br>rust/itoa-1.0.19/LICENSE-MIT |
| javascriptcore-rs | 1.1.2 | MIT | rust/javascriptcore-rs-1.1.2/LICENSE |
| javascriptcore-rs-sys | 1.1.1 | MIT | rust/javascriptcore-rs-sys-1.1.1/LICENSE |
| jiff | 0.2.46 | Unlicense OR MIT | rust/jiff-0.2.46/COPYING<br>rust/jiff-0.2.46/UNLICENSE<br>rust/jiff-0.2.46/LICENSE-MIT |
| jiff | 1.0.2 | Unlicense OR MIT | rust/jiff-1.0.2/COPYING<br>rust/jiff-1.0.2/UNLICENSE<br>rust/jiff-1.0.2/LICENSE-MIT |
| jiff-core | 0.1.8 | Unlicense OR MIT | rust/jiff-core-0.1.8/COPYING<br>rust/jiff-core-0.1.8/UNLICENSE<br>rust/jiff-core-0.1.8/LICENSE-MIT |
| jiff-core | 1.0.1 | Unlicense OR MIT | rust/jiff-core-1.0.1/COPYING<br>rust/jiff-core-1.0.1/UNLICENSE<br>rust/jiff-core-1.0.1/LICENSE-MIT |
| jiff-static | 0.2.46 | Unlicense OR MIT | rust/jiff-static-0.2.46/COPYING<br>rust/jiff-static-0.2.46/UNLICENSE<br>rust/jiff-static-0.2.46/LICENSE-MIT |
| jiff-static | 1.0.2 | Unlicense OR MIT | rust/jiff-static-1.0.2/COPYING<br>rust/jiff-static-1.0.2/UNLICENSE<br>rust/jiff-static-1.0.2/LICENSE-MIT |
| jiff-tzdb | 0.1.10 | Unlicense OR MIT | rust/jiff-tzdb-0.1.10/COPYING<br>rust/jiff-tzdb-0.1.10/UNLICENSE<br>rust/jiff-tzdb-0.1.10/LICENSE-MIT |
| jiff-tzdb | 1.0.0 | Unlicense OR MIT | rust/jiff-tzdb-1.0.0/COPYING<br>rust/jiff-tzdb-1.0.0/UNLICENSE<br>rust/jiff-tzdb-1.0.0/LICENSE-MIT |
| jiff-tzdb-platform | 0.1.3 | Unlicense OR MIT | rust/jiff-tzdb-platform-0.1.3/COPYING<br>rust/jiff-tzdb-platform-0.1.3/UNLICENSE<br>rust/jiff-tzdb-platform-0.1.3/LICENSE-MIT |
| jiff-tzdb-platform | 1.0.0 | Unlicense OR MIT | rust/jiff-tzdb-platform-1.0.0/COPYING<br>rust/jiff-tzdb-platform-1.0.0/UNLICENSE<br>rust/jiff-tzdb-platform-1.0.0/LICENSE-MIT |
| jni | 0.21.1 | MIT/Apache-2.0 | rust/jni-0.21.1/LICENSE-APACHE<br>rust/jni-0.21.1/LICENSE-MIT |
| jni-sys | 0.3.1 | MIT OR Apache-2.0 | rust/jni-sys-0.3.1/LICENSE-APACHE<br>rust/jni-sys-0.3.1/LICENSE-MIT |
| jni-sys | 0.4.1 | MIT OR Apache-2.0 | rust/jni-sys-0.4.1/LICENSE-APACHE<br>rust/jni-sys-0.4.1/LICENSE-MIT |
| jni-sys-macros | 0.4.1 | MIT OR Apache-2.0 | common/Apache-2.0.txt<br>common/MIT.txt |
| js-sys | 0.3.107 | MIT OR Apache-2.0 | rust/js-sys-0.3.107/LICENSE-APACHE<br>rust/js-sys-0.3.107/LICENSE-MIT |
| json-patch | 4.2.0 | MIT/Apache-2.0 | rust/json-patch-4.2.0/LICENSE-APACHE<br>rust/json-patch-4.2.0/LICENSE-MIT |
| jsonptr | 0.7.1 | MIT OR Apache-2.0 | rust/jsonptr-0.7.1/LICENSE-APACHE<br>rust/jsonptr-0.7.1/LICENSE-MIT |
| keyboard-types | 0.8.3 | MIT OR Apache-2.0 | rust/keyboard-types-0.8.3/LICENSE-APACHE<br>rust/keyboard-types-0.8.3/LICENSE-MIT |
| libappindicator | 0.9.0 | Apache-2.0 OR MIT | rust/libappindicator-0.9.0/LICENSE-APACHE<br>rust/libappindicator-0.9.0/LICENSE-MIT |
| libappindicator-sys | 0.9.0 | Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt |
| libc | 0.2.191 | MIT OR Apache-2.0 | rust/libc-0.2.191/LICENSE-APACHE<br>rust/libc-0.2.191/LICENSE-MIT |
| libdbus-sys | 0.2.7 | Apache-2.0/MIT | rust/libdbus-sys-0.2.7/LICENSE-APACHE<br>rust/libdbus-sys-0.2.7/LICENSE-MIT |
| libloading | 0.7.4 | ISC | rust/libloading-0.7.4/LICENSE |
| libredox | 0.1.25 | MIT | rust/libredox-0.1.25/LICENSE |
| link-section | 0.19.4 | Apache-2.0 OR MIT | rust/link-section-0.19.4/LICENSE-APACHE<br>rust/link-section-0.19.4/LICENSE-MIT |
| litemap | 0.8.3 | Unicode-3.0 | rust/litemap-0.8.3/LICENSE |
| lock_api | 0.4.14 | MIT OR Apache-2.0 | rust/lock_api-0.4.14/LICENSE-APACHE<br>rust/lock_api-0.4.14/LICENSE-MIT |
| log | 0.4.35 | MIT OR Apache-2.0 | rust/log-0.4.35/LICENSE-APACHE<br>rust/log-0.4.35/LICENSE-MIT |
| markup5ever | 0.39.0 | MIT OR Apache-2.0 | rust/markup5ever-0.39.0/LICENSE-APACHE<br>rust/markup5ever-0.39.0/LICENSE-MIT |
| markup5ever | 0.40.0 | MIT OR Apache-2.0 | rust/markup5ever-0.40.0/LICENSE-APACHE<br>rust/markup5ever-0.40.0/LICENSE-MIT |
| memchr | 2.8.3 | Unlicense OR MIT | rust/memchr-2.8.3/COPYING<br>rust/memchr-2.8.3/UNLICENSE<br>rust/memchr-2.8.3/LICENSE-MIT |
| memoffset | 0.9.1 | MIT | rust/memoffset-0.9.1/LICENSE |
| mime | 0.3.18 | MIT OR Apache-2.0 | rust/mime-0.3.18/LICENSE-APACHE<br>rust/mime-0.3.18/LICENSE-MIT |
| miniz_oxide | 0.8.9 | MIT OR Zlib OR Apache-2.0 | rust/miniz_oxide-0.8.9/LICENSE-ZLIB.md<br>rust/miniz_oxide-0.8.9/LICENSE-MIT.md<br>rust/miniz_oxide-0.8.9/LICENSE<br>rust/miniz_oxide-0.8.9/LICENSE-APACHE.md |
| miniz_oxide | 0.9.1 | MIT OR Zlib OR Apache-2.0 | rust/miniz_oxide-0.9.1/LICENSE-ZLIB.md<br>rust/miniz_oxide-0.9.1/LICENSE-MIT.md<br>rust/miniz_oxide-0.9.1/LICENSE<br>rust/miniz_oxide-0.9.1/LICENSE-APACHE.md |
| mio | 1.2.5 | MIT | rust/mio-1.2.5/LICENSE |
| muda | 0.20.0 | Apache-2.0 OR MIT | rust/muda-0.20.0/LICENSE-APACHE<br>rust/muda-0.20.0/LICENSE.spdx<br>rust/muda-0.20.0/LICENSE-MIT |
| ndk | 0.9.0 | MIT OR Apache-2.0 | common/Apache-2.0.txt<br>common/MIT.txt |
| ndk-context | 0.1.1 | MIT OR Apache-2.0 | common/Apache-2.0.txt<br>common/MIT.txt |
| ndk-sys | 0.6.0+11769913 | MIT OR Apache-2.0 | common/Apache-2.0.txt<br>common/MIT.txt |
| new_debug_unreachable | 1.0.6 | MIT | rust/new_debug_unreachable-1.0.6/LICENSE-MIT |
| num-conv | 0.2.2 | MIT OR Apache-2.0 | rust/num-conv-0.2.2/LICENSE-Apache<br>rust/num-conv-0.2.2/LICENSE-MIT |
| num-traits | 0.2.19 | MIT OR Apache-2.0 | rust/num-traits-0.2.19/LICENSE-APACHE<br>rust/num-traits-0.2.19/LICENSE-MIT |
| num_enum | 0.7.6 | BSD-3-Clause OR MIT OR Apache-2.0 | rust/num_enum-0.7.6/LICENSE-APACHE<br>rust/num_enum-0.7.6/LICENSE-BSD<br>rust/num_enum-0.7.6/LICENSE-MIT |
| num_enum_derive | 0.7.6 | BSD-3-Clause OR MIT OR Apache-2.0 | rust/num_enum_derive-0.7.6/LICENSE-APACHE<br>rust/num_enum_derive-0.7.6/LICENSE-BSD<br>rust/num_enum_derive-0.7.6/LICENSE-MIT |
| objc2 | 0.6.5 | MIT | common/MIT.txt |
| objc2-app-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-cloud-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-core-data | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-core-foundation | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-core-graphics | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-core-image | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-core-location | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-core-text | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-encode | 4.1.0 | MIT | common/MIT.txt |
| objc2-exception-helper | 0.1.1 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-foundation | 0.3.2 | MIT | common/MIT.txt |
| objc2-io-surface | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-quartz-core | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-ui-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-user-notifications | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| objc2-web-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt<br>common/Zlib.txt |
| once_cell | 1.21.4 | MIT OR Apache-2.0 | rust/once_cell-1.21.4/LICENSE-APACHE<br>rust/once_cell-1.21.4/LICENSE-MIT |
| option-ext | 0.2.0 | MPL-2.0 | rust/option-ext-0.2.0/LICENSE.txt |
| pango | 0.18.3 | MIT | rust/pango-0.18.3/COPYRIGHT<br>rust/pango-0.18.3/LICENSE |
| pango-sys | 0.18.0 | MIT | rust/pango-sys-0.18.0/LICENSE |
| parking_lot | 0.12.5 | MIT OR Apache-2.0 | rust/parking_lot-0.12.5/LICENSE-APACHE<br>rust/parking_lot-0.12.5/LICENSE-MIT |
| parking_lot_core | 0.9.12 | MIT OR Apache-2.0 | rust/parking_lot_core-0.9.12/LICENSE-APACHE<br>rust/parking_lot_core-0.9.12/LICENSE-MIT |
| percent-encoding | 2.3.2 | MIT OR Apache-2.0 | rust/percent-encoding-2.3.2/LICENSE-APACHE<br>rust/percent-encoding-2.3.2/LICENSE-MIT |
| phf | 0.13.1 | MIT | rust/phf-0.13.1/LICENSE |
| phf | 0.14.0 | MIT | rust/phf-0.14.0/LICENSE |
| phf_codegen | 0.13.1 | MIT | rust/phf_codegen-0.13.1/LICENSE |
| phf_codegen | 0.14.0 | MIT | rust/phf_codegen-0.14.0/LICENSE |
| phf_generator | 0.13.1 | MIT | rust/phf_generator-0.13.1/LICENSE |
| phf_generator | 0.14.0 | MIT | rust/phf_generator-0.14.0/LICENSE |
| phf_macros | 0.13.1 | MIT | rust/phf_macros-0.13.1/LICENSE |
| phf_macros | 0.14.0 | MIT | rust/phf_macros-0.14.0/LICENSE |
| phf_shared | 0.13.1 | MIT | rust/phf_shared-0.13.1/LICENSE |
| phf_shared | 0.14.0 | MIT | rust/phf_shared-0.14.0/LICENSE |
| pin-project-lite | 0.2.18 | Apache-2.0 OR MIT | rust/pin-project-lite-0.2.18/LICENSE-APACHE<br>rust/pin-project-lite-0.2.18/LICENSE-MIT |
| pkg-config | 0.3.34 | MIT OR Apache-2.0 | rust/pkg-config-0.3.34/LICENSE-APACHE<br>rust/pkg-config-0.3.34/LICENSE-MIT |
| plist | 1.10.4 | MIT | rust/plist-1.10.4/LICENCE |
| png | 0.18.1 | MIT OR Apache-2.0 | rust/png-0.18.1/LICENSE-APACHE<br>rust/png-0.18.1/LICENSE-MIT |
| portable-atomic | 1.15.0 | Apache-2.0 OR MIT | rust/portable-atomic-1.15.0/LICENSE-APACHE<br>rust/portable-atomic-1.15.0/LICENSE-MIT |
| portable-atomic-util | 0.2.8 | Apache-2.0 OR MIT | rust/portable-atomic-util-0.2.8/LICENSE-APACHE<br>rust/portable-atomic-util-0.2.8/LICENSE-MIT |
| potential_utf | 0.1.6 | Unicode-3.0 | rust/potential_utf-0.1.6/LICENSE |
| powerfmt | 0.2.1 | MIT OR Apache-2.0 | rust/powerfmt-0.2.1/LICENSE-Apache<br>rust/powerfmt-0.2.1/LICENSE-MIT |
| precomputed-hash | 0.1.1 | MIT | rust/precomputed-hash-0.1.1/LICENSE |
| proc-macro-crate | 1.3.1 | MIT OR Apache-2.0 | rust/proc-macro-crate-1.3.1/LICENSE-APACHE<br>rust/proc-macro-crate-1.3.1/LICENSE-MIT |
| proc-macro-crate | 2.0.2 | MIT OR Apache-2.0 | rust/proc-macro-crate-2.0.2/LICENSE-APACHE<br>rust/proc-macro-crate-2.0.2/LICENSE-MIT |
| proc-macro-crate | 3.5.0 | MIT OR Apache-2.0 | rust/proc-macro-crate-3.5.0/LICENSE-APACHE<br>rust/proc-macro-crate-3.5.0/LICENSE-MIT |
| proc-macro-error | 1.0.4 | MIT OR Apache-2.0 | rust/proc-macro-error-1.0.4/LICENSE-APACHE<br>rust/proc-macro-error-1.0.4/LICENSE-MIT |
| proc-macro-error-attr | 1.0.4 | MIT OR Apache-2.0 | rust/proc-macro-error-attr-1.0.4/LICENSE-APACHE<br>rust/proc-macro-error-attr-1.0.4/LICENSE-MIT |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 | rust/proc-macro2-1.0.107/LICENSE-APACHE<br>rust/proc-macro2-1.0.107/LICENSE-MIT |
| quick-xml | 0.42.0 | MIT | rust/quick-xml-0.42.0/LICENSE-MIT.md |
| quote | 1.0.47 | MIT OR Apache-2.0 | rust/quote-1.0.47/LICENSE-APACHE<br>rust/quote-1.0.47/LICENSE-MIT |
| r-efi | 5.3.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later | rust/r-efi-5.3.0/AUTHORS |
| r-efi | 6.0.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later | rust/r-efi-6.0.0/AUTHORS |
| raw-window-handle | 0.6.2 | MIT OR Apache-2.0 OR Zlib | rust/raw-window-handle-0.6.2/LICENSE-ZLIB.md<br>rust/raw-window-handle-0.6.2/LICENSE-MIT.md<br>rust/raw-window-handle-0.6.2/LICENSE-APACHE.md |
| redox_syscall | 0.5.18 | MIT | rust/redox_syscall-0.5.18/LICENSE |
| redox_users | 0.5.3 | MIT | rust/redox_users-0.5.3/LICENSE |
| ref-cast | 1.0.27 | MIT OR Apache-2.0 | rust/ref-cast-1.0.27/LICENSE-APACHE<br>rust/ref-cast-1.0.27/LICENSE-MIT |
| ref-cast-impl | 1.0.27 | MIT OR Apache-2.0 | rust/ref-cast-impl-1.0.27/LICENSE-APACHE<br>rust/ref-cast-impl-1.0.27/LICENSE-MIT |
| regex | 1.13.2 | MIT OR Apache-2.0 | rust/regex-1.13.2/LICENSE-APACHE<br>rust/regex-1.13.2/LICENSE-MIT |
| regex-automata | 0.4.19 | MIT OR Apache-2.0 | rust/regex-automata-0.4.19/LICENSE-APACHE<br>rust/regex-automata-0.4.19/LICENSE-MIT |
| regex-syntax | 0.8.12 | MIT OR Apache-2.0 | rust/regex-syntax-0.8.12/LICENSE-APACHE<br>rust/regex-syntax-0.8.12/LICENSE-MIT |
| reqwest | 0.13.5 | MIT OR Apache-2.0 | rust/reqwest-0.13.5/LICENSE-APACHE<br>rust/reqwest-0.13.5/LICENSE-MIT |
| rfd | 0.17.2 | MIT | rust/rfd-0.17.2/LICENSE |
| rustc-hash | 2.1.3 | Apache-2.0 OR MIT | rust/rustc-hash-2.1.3/LICENSE-APACHE<br>rust/rustc-hash-2.1.3/LICENSE-MIT |
| rustc_version | 0.4.1 | MIT OR Apache-2.0 | rust/rustc_version-0.4.1/LICENSE-APACHE<br>rust/rustc_version-0.4.1/LICENSE-MIT |
| rustversion | 1.0.23 | MIT OR Apache-2.0 | rust/rustversion-1.0.23/LICENSE-APACHE<br>rust/rustversion-1.0.23/LICENSE-MIT |
| same-file | 1.0.6 | Unlicense/MIT | rust/same-file-1.0.6/COPYING<br>rust/same-file-1.0.6/UNLICENSE<br>rust/same-file-1.0.6/LICENSE-MIT |
| schemars | 0.8.22 | MIT | rust/schemars-0.8.22/LICENSE |
| schemars | 0.9.0 | MIT | rust/schemars-0.9.0/LICENSE |
| schemars | 1.2.3 | MIT | rust/schemars-1.2.3/LICENSE |
| schemars_derive | 0.8.22 | MIT | rust/schemars_derive-0.8.22/LICENSE |
| scopeguard | 1.2.0 | MIT OR Apache-2.0 | rust/scopeguard-1.2.0/LICENSE-APACHE<br>rust/scopeguard-1.2.0/LICENSE-MIT |
| selectors | 0.38.0 | MPL-2.0 | common/MPL-2.0.txt |
| selectors | 0.41.0 | MPL-2.0 | common/MPL-2.0.txt |
| semver | 1.0.28 | MIT OR Apache-2.0 | rust/semver-1.0.28/LICENSE-APACHE<br>rust/semver-1.0.28/LICENSE-MIT |
| serde | 1.0.229 | MIT OR Apache-2.0 | rust/serde-1.0.229/LICENSE-APACHE<br>rust/serde-1.0.229/LICENSE-MIT |
| serde-untagged | 0.1.9 | MIT OR Apache-2.0 | rust/serde-untagged-0.1.9/LICENSE-APACHE<br>rust/serde-untagged-0.1.9/LICENSE-MIT |
| serde_core | 1.0.229 | MIT OR Apache-2.0 | rust/serde_core-1.0.229/LICENSE-APACHE<br>rust/serde_core-1.0.229/LICENSE-MIT |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 | rust/serde_derive-1.0.229/LICENSE-APACHE<br>rust/serde_derive-1.0.229/LICENSE-MIT |
| serde_derive_internals | 0.29.1 | MIT OR Apache-2.0 | rust/serde_derive_internals-0.29.1/LICENSE-APACHE<br>rust/serde_derive_internals-0.29.1/LICENSE-MIT |
| serde_json | 1.0.157 | MIT OR Apache-2.0 | rust/serde_json-1.0.157/LICENSE-APACHE<br>rust/serde_json-1.0.157/LICENSE-MIT |
| serde_repr | 0.1.21 | MIT OR Apache-2.0 | rust/serde_repr-0.1.21/LICENSE-APACHE<br>rust/serde_repr-0.1.21/LICENSE-MIT |
| serde_spanned | 0.6.9 | MIT OR Apache-2.0 | rust/serde_spanned-0.6.9/LICENSE-APACHE<br>rust/serde_spanned-0.6.9/LICENSE-MIT |
| serde_spanned | 1.1.3 | MIT OR Apache-2.0 | rust/serde_spanned-1.1.3/LICENSE-APACHE<br>rust/serde_spanned-1.1.3/LICENSE-MIT |
| serde_with | 3.25.0 | MIT OR Apache-2.0 | rust/serde_with-3.25.0/LICENSE-APACHE<br>rust/serde_with-3.25.0/LICENSE-MIT |
| serde_with_macros | 3.25.0 | MIT OR Apache-2.0 | rust/serde_with_macros-3.25.0/LICENSE-APACHE<br>rust/serde_with_macros-3.25.0/LICENSE-MIT |
| serialize-to-javascript | 0.1.2 | MIT OR Apache-2.0 | rust/serialize-to-javascript-0.1.2/LICENSE-APACHE<br>rust/serialize-to-javascript-0.1.2/LICENSE-MIT |
| serialize-to-javascript-impl | 0.1.2 | MIT OR Apache-2.0 | rust/serialize-to-javascript-impl-0.1.2/LICENSE-APACHE<br>rust/serialize-to-javascript-impl-0.1.2/LICENSE-MIT |
| servo_arc | 0.4.3 | MIT OR Apache-2.0 | rust/servo_arc-0.4.3/LICENSE-APACHE<br>rust/servo_arc-0.4.3/LICENSE-MIT |
| servo_arc | 0.5.0 | MIT OR Apache-2.0 | rust/servo_arc-0.5.0/LICENSE-APACHE<br>rust/servo_arc-0.5.0/LICENSE-MIT |
| sha2 | 0.10.9 | MIT OR Apache-2.0 | rust/sha2-0.10.9/LICENSE-APACHE<br>rust/sha2-0.10.9/LICENSE-MIT |
| sha2 | 0.11.1 | MIT OR Apache-2.0 | rust/sha2-0.11.1/LICENSE-APACHE<br>rust/sha2-0.11.1/LICENSE-MIT |
| shlex | 2.0.1 | MIT OR Apache-2.0 | rust/shlex-2.0.1/LICENSE-APACHE<br>rust/shlex-2.0.1/LICENSE-MIT |
| simd-adler32 | 0.3.10 | MIT | rust/simd-adler32-0.3.10/LICENSE.md |
| siphasher | 1.0.4 | MIT OR Apache-2.0 | rust/siphasher-1.0.4/LICENSE-APACHE<br>rust/siphasher-1.0.4/COPYING<br>rust/siphasher-1.0.4/LICENSE-MIT |
| slab | 0.4.12 | MIT | rust/slab-0.4.12/LICENSE |
| smallvec | 1.16.6 | MIT OR Apache-2.0 | rust/smallvec-1.16.6/LICENSE-APACHE<br>rust/smallvec-1.16.6/LICENSE-MIT |
| socket2 | 0.6.5 | MIT OR Apache-2.0 | rust/socket2-0.6.5/LICENSE-APACHE<br>rust/socket2-0.6.5/LICENSE-MIT |
| softbuffer | 0.4.8 | MIT OR Apache-2.0 | rust/softbuffer-0.4.8/LICENSE-APACHE<br>rust/softbuffer-0.4.8/LICENSE-MIT |
| soup3 | 0.5.0 | MIT | rust/soup3-0.5.0/LICENSE |
| soup3-sys | 0.5.0 | MIT | rust/soup3-sys-0.5.0/LICENSE |
| stable_deref_trait | 1.2.1 | MIT OR Apache-2.0 | rust/stable_deref_trait-1.2.1/LICENSE-APACHE<br>rust/stable_deref_trait-1.2.1/LICENSE-MIT |
| static_vcruntime | 3.0.0 | MIT OR Apache-2.0 OR Zlib | rust/static_vcruntime-3.0.0/LICENSE-APACHE<br>rust/static_vcruntime-3.0.0/LICENSE-ZLIB<br>rust/static_vcruntime-3.0.0/LICENSE<br>rust/static_vcruntime-3.0.0/LICENSE-MIT |
| string_cache | 0.11.0 | MIT OR Apache-2.0 | rust/string_cache-0.11.0/LICENSE-APACHE<br>rust/string_cache-0.11.0/LICENSE-MIT |
| string_cache | 0.9.0 | MIT OR Apache-2.0 | rust/string_cache-0.9.0/LICENSE-APACHE<br>rust/string_cache-0.9.0/LICENSE-MIT |
| string_cache_codegen | 0.11.2 | MIT OR Apache-2.0 | rust/string_cache_codegen-0.11.2/LICENSE-APACHE<br>rust/string_cache_codegen-0.11.2/LICENSE-MIT |
| string_cache_codegen | 0.6.1 | MIT OR Apache-2.0 | rust/string_cache_codegen-0.6.1/LICENSE-APACHE<br>rust/string_cache_codegen-0.6.1/LICENSE-MIT |
| strsim | 0.11.1 | MIT | rust/strsim-0.11.1/LICENSE |
| swift-rs | 1.0.9 | MIT OR Apache-2.0 | rust/swift-rs-1.0.9/LICENSE-APACHE<br>rust/swift-rs-1.0.9/LICENSE-MIT |
| syn | 1.0.109 | MIT OR Apache-2.0 | rust/syn-1.0.109/LICENSE-APACHE<br>rust/syn-1.0.109/LICENSE-MIT |
| syn | 2.0.119 | MIT OR Apache-2.0 | rust/syn-2.0.119/LICENSE-APACHE<br>rust/syn-2.0.119/LICENSE-MIT |
| syn | 3.0.10 | MIT OR Apache-2.0 | rust/syn-3.0.10/LICENSE-APACHE<br>rust/syn-3.0.10/LICENSE-MIT |
| sync_wrapper | 1.0.2 | Apache-2.0 | rust/sync_wrapper-1.0.2/LICENSE |
| synstructure | 0.14.0 | MIT | rust/synstructure-0.14.0/LICENSE |
| system-deps | 6.2.2 | MIT OR Apache-2.0 | rust/system-deps-6.2.2/LICENSE-APACHE<br>rust/system-deps-6.2.2/LICENSE-MIT |
| tao | 0.37.3 | Apache-2.0 | rust/tao-0.37.3/LICENSE.spdx<br>rust/tao-0.37.3/LICENSE |
| tao-macros | 0.1.4 | MIT OR Apache-2.0 | rust/tao-macros-0.1.4/LICENSE-APACHE<br>rust/tao-macros-0.1.4/LICENSE.spdx<br>rust/tao-macros-0.1.4/LICENSE-MIT |
| target-lexicon | 0.12.16 | Apache-2.0 WITH LLVM-exception | rust/target-lexicon-0.12.16/LICENSE |
| tauri | 2.12.7 | Apache-2.0 OR MIT | rust/tauri-2.12.7/LICENSE-MIT<br>rust/tauri-2.12.7/LICENSE-APACHE-2.0 |
| tauri-build | 2.7.6 | Apache-2.0 OR MIT | rust/tauri-build-2.7.6/LICENSE-MIT<br>rust/tauri-build-2.7.6/LICENSE-APACHE-2.0 |
| tauri-codegen | 2.7.6 | Apache-2.0 OR MIT | rust/tauri-codegen-2.7.6/LICENSE-MIT<br>rust/tauri-codegen-2.7.6/LICENSE-APACHE-2.0 |
| tauri-macros | 2.7.6 | Apache-2.0 OR MIT | rust/tauri-macros-2.7.6/LICENSE-MIT<br>rust/tauri-macros-2.7.6/LICENSE-APACHE-2.0 |
| tauri-plugin | 2.7.4 | Apache-2.0 OR MIT | common/Apache-2.0.txt<br>common/MIT.txt |
| tauri-plugin-dialog | 2.8.4 | Apache-2.0 OR MIT | rust/tauri-plugin-dialog-2.8.4/LICENSE.spdx<br>rust/tauri-plugin-dialog-2.8.4/LICENSE_MIT<br>rust/tauri-plugin-dialog-2.8.4/LICENSE_APACHE-2.0 |
| tauri-plugin-fs | 2.7.1 | Apache-2.0 OR MIT | rust/tauri-plugin-fs-2.7.1/LICENSE.spdx<br>rust/tauri-plugin-fs-2.7.1/LICENSE_MIT<br>rust/tauri-plugin-fs-2.7.1/LICENSE_APACHE-2.0 |
| tauri-runtime | 2.12.4 | Apache-2.0 OR MIT | rust/tauri-runtime-2.12.4/LICENSE-MIT<br>rust/tauri-runtime-2.12.4/LICENSE-APACHE-2.0 |
| tauri-runtime-wry | 2.12.5 | Apache-2.0 OR MIT | rust/tauri-runtime-wry-2.12.5/LICENSE-MIT<br>rust/tauri-runtime-wry-2.12.5/LICENSE-APACHE-2.0 |
| tauri-utils | 2.10.4 | Apache-2.0 OR MIT | rust/tauri-utils-2.10.4/LICENSE-MIT<br>rust/tauri-utils-2.10.4/LICENSE-APACHE-2.0 |
| tauri-winres | 0.3.7 | MIT | rust/tauri-winres-0.3.7/LICENSE |
| tendril | 0.5.1 | MIT OR Apache-2.0 | rust/tendril-0.5.1/LICENSE-APACHE<br>rust/tendril-0.5.1/LICENSE-MIT |
| thiserror | 1.0.69 | MIT OR Apache-2.0 | rust/thiserror-1.0.69/LICENSE-APACHE<br>rust/thiserror-1.0.69/LICENSE-MIT |
| thiserror | 2.0.21 | MIT OR Apache-2.0 | rust/thiserror-2.0.21/LICENSE-APACHE<br>rust/thiserror-2.0.21/LICENSE-MIT |
| thiserror-impl | 1.0.69 | MIT OR Apache-2.0 | rust/thiserror-impl-1.0.69/LICENSE-APACHE<br>rust/thiserror-impl-1.0.69/LICENSE-MIT |
| thiserror-impl | 2.0.21 | MIT OR Apache-2.0 | rust/thiserror-impl-2.0.21/LICENSE-APACHE<br>rust/thiserror-impl-2.0.21/LICENSE-MIT |
| time | 0.3.55 | MIT OR Apache-2.0 | rust/time-0.3.55/LICENSE-Apache<br>rust/time-0.3.55/LICENSE-MIT |
| time-core | 0.1.9 | MIT OR Apache-2.0 | rust/time-core-0.1.9/LICENSE-Apache<br>rust/time-core-0.1.9/LICENSE-MIT |
| time-macros | 0.2.32 | MIT OR Apache-2.0 | rust/time-macros-0.2.32/LICENSE-Apache<br>rust/time-macros-0.2.32/LICENSE-MIT |
| tinystr | 0.8.5 | Unicode-3.0 | rust/tinystr-0.8.5/LICENSE |
| tinyvec | 1.13.3 | Zlib OR Apache-2.0 OR MIT | rust/tinyvec-1.13.3/LICENSE-ZLIB.md<br>rust/tinyvec-1.13.3/LICENSE-MIT.md<br>rust/tinyvec-1.13.3/LICENSE-APACHE.md |
| tokio | 1.54.1 | MIT | rust/tokio-1.54.1/LICENSE |
| tokio-util | 0.7.20 | MIT | rust/tokio-util-0.7.20/LICENSE |
| toml | 0.8.2 | MIT OR Apache-2.0 | rust/toml-0.8.2/LICENSE-APACHE<br>rust/toml-0.8.2/LICENSE-MIT |
| toml | 1.2.2+spec-1.1.0 | MIT OR Apache-2.0 | rust/toml-1.2.2+spec-1.1.0/LICENSE-APACHE<br>rust/toml-1.2.2+spec-1.1.0/LICENSE-MIT |
| toml_datetime | 0.6.3 | MIT OR Apache-2.0 | rust/toml_datetime-0.6.3/LICENSE-APACHE<br>rust/toml_datetime-0.6.3/LICENSE-MIT |
| toml_datetime | 1.1.3+spec-1.1.0 | MIT OR Apache-2.0 | rust/toml_datetime-1.1.3+spec-1.1.0/LICENSE-APACHE<br>rust/toml_datetime-1.1.3+spec-1.1.0/LICENSE-MIT |
| toml_edit | 0.19.15 | MIT OR Apache-2.0 | rust/toml_edit-0.19.15/LICENSE-APACHE<br>rust/toml_edit-0.19.15/LICENSE-MIT |
| toml_edit | 0.20.2 | MIT OR Apache-2.0 | rust/toml_edit-0.20.2/LICENSE-APACHE<br>rust/toml_edit-0.20.2/LICENSE-MIT |
| toml_edit | 0.25.20+spec-1.1.0 | MIT OR Apache-2.0 | rust/toml_edit-0.25.20+spec-1.1.0/LICENSE-APACHE<br>rust/toml_edit-0.25.20+spec-1.1.0/LICENSE-MIT |
| toml_parser | 1.1.6+spec-1.1.0 | MIT OR Apache-2.0 | rust/toml_parser-1.1.6+spec-1.1.0/LICENSE-APACHE<br>rust/toml_parser-1.1.6+spec-1.1.0/LICENSE-MIT |
| toml_writer | 1.2.0+spec-1.1.0 | MIT OR Apache-2.0 | rust/toml_writer-1.2.0+spec-1.1.0/LICENSE-APACHE<br>rust/toml_writer-1.2.0+spec-1.1.0/LICENSE-MIT |
| tower | 0.5.3 | MIT | rust/tower-0.5.3/LICENSE |
| tower-http | 0.6.11 | MIT | rust/tower-http-0.6.11/LICENSE |
| tower-layer | 0.3.3 | MIT | rust/tower-layer-0.3.3/LICENSE |
| tower-service | 0.3.3 | MIT | rust/tower-service-0.3.3/LICENSE |
| tracing | 0.1.44 | MIT | rust/tracing-0.1.44/LICENSE |
| tracing-core | 0.1.36 | MIT | rust/tracing-core-0.1.36/LICENSE |
| tray-icon | 0.25.1 | MIT OR Apache-2.0 | rust/tray-icon-0.25.1/LICENSE-APACHE<br>rust/tray-icon-0.25.1/LICENSE.spdx<br>rust/tray-icon-0.25.1/LICENSE-MIT |
| try-lock | 0.2.5 | MIT | rust/try-lock-0.2.5/LICENSE |
| typeid | 1.0.3 | MIT OR Apache-2.0 | rust/typeid-1.0.3/LICENSE-APACHE<br>rust/typeid-1.0.3/LICENSE-MIT |
| typenum | 1.20.1 | MIT OR Apache-2.0 | rust/typenum-1.20.1/LICENSE-APACHE<br>rust/typenum-1.20.1/LICENSE<br>rust/typenum-1.20.1/LICENSE-MIT |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 | rust/unicode-ident-1.0.27/LICENSE-APACHE<br>rust/unicode-ident-1.0.27/LICENSE-UNICODE<br>rust/unicode-ident-1.0.27/LICENSE-MIT |
| unicode-segmentation | 1.13.3 | MIT OR Apache-2.0 | rust/unicode-segmentation-1.13.3/LICENSE-APACHE<br>rust/unicode-segmentation-1.13.3/COPYRIGHT<br>rust/unicode-segmentation-1.13.3/LICENSE-MIT |
| url | 2.5.9 | MIT OR Apache-2.0 | rust/url-2.5.9/LICENSE-APACHE<br>rust/url-2.5.9/LICENSE-MIT |
| urlpattern | 0.6.0 | MIT | rust/urlpattern-0.6.0/LICENSE |
| utf8_iter | 1.1.0 | Apache-2.0 OR MIT | rust/utf8_iter-1.1.0/LICENSE-APACHE<br>rust/utf8_iter-1.1.0/COPYRIGHT<br>rust/utf8_iter-1.1.0/LICENSE-MIT |
| utf_types | 1.0.0 | Apache-2.0 OR MIT | rust/utf_types-1.0.0/LICENSE-APACHE<br>rust/utf_types-1.0.0/COPYRIGHT<br>rust/utf_types-1.0.0/LICENSE-MIT |
| uuid | 1.29.3 | Apache-2.0 OR MIT | rust/uuid-1.29.3/LICENSE-APACHE<br>rust/uuid-1.29.3/LICENSE-MIT |
| version-compare | 0.2.1 | MIT | rust/version-compare-0.2.1/LICENSE |
| version_check | 0.9.5 | MIT/Apache-2.0 | rust/version_check-0.9.5/LICENSE-APACHE<br>rust/version_check-0.9.5/LICENSE-MIT |
| vswhom | 0.1.0 | MIT | rust/vswhom-0.1.0/LICENSE |
| vswhom-sys | 0.1.3 | MIT | rust/vswhom-sys-0.1.3/LICENSE |
| walkdir | 2.5.1 | Unlicense/MIT | rust/walkdir-2.5.1/COPYING<br>rust/walkdir-2.5.1/UNLICENSE<br>rust/walkdir-2.5.1/LICENSE-MIT |
| want | 0.3.2 | MIT | rust/want-0.3.2/LICENSE |
| wasi | 0.11.1+wasi-snapshot-preview1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | rust/wasi-0.11.1+wasi-snapshot-preview1/LICENSE-APACHE<br>rust/wasi-0.11.1+wasi-snapshot-preview1/LICENSE-MIT<br>rust/wasi-0.11.1+wasi-snapshot-preview1/LICENSE-Apache-2.0_WITH_LLVM-exception |
| wasip2 | 1.0.4+wasi-0.2.12 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | rust/wasip2-1.0.4+wasi-0.2.12/LICENSE-APACHE<br>rust/wasip2-1.0.4+wasi-0.2.12/LICENSE-MIT<br>rust/wasip2-1.0.4+wasi-0.2.12/LICENSE-Apache-2.0_WITH_LLVM-exception |
| wasm-bindgen | 0.2.130 | MIT OR Apache-2.0 | rust/wasm-bindgen-0.2.130/LICENSE-APACHE<br>rust/wasm-bindgen-0.2.130/LICENSE-MIT |
| wasm-bindgen-futures | 0.4.80 | MIT OR Apache-2.0 | rust/wasm-bindgen-futures-0.4.80/LICENSE-APACHE<br>rust/wasm-bindgen-futures-0.4.80/LICENSE-MIT |
| wasm-bindgen-macro | 0.2.130 | MIT OR Apache-2.0 | rust/wasm-bindgen-macro-0.2.130/LICENSE-APACHE<br>rust/wasm-bindgen-macro-0.2.130/LICENSE-MIT |
| wasm-bindgen-macro-support | 0.2.130 | MIT OR Apache-2.0 | rust/wasm-bindgen-macro-support-0.2.130/LICENSE-APACHE<br>rust/wasm-bindgen-macro-support-0.2.130/LICENSE-MIT |
| wasm-bindgen-shared | 0.2.130 | MIT OR Apache-2.0 | rust/wasm-bindgen-shared-0.2.130/LICENSE-APACHE<br>rust/wasm-bindgen-shared-0.2.130/LICENSE-MIT |
| wasm-streams | 0.5.0 | MIT OR Apache-2.0 | rust/wasm-streams-0.5.0/LICENSE-APACHE<br>rust/wasm-streams-0.5.0/LICENSE-MIT |
| web-sys | 0.3.107 | MIT OR Apache-2.0 | rust/web-sys-0.3.107/LICENSE-APACHE<br>rust/web-sys-0.3.107/LICENSE-MIT |
| web-time | 1.1.0 | MIT OR Apache-2.0 | rust/web-time-1.1.0/LICENSE-APACHE<br>rust/web-time-1.1.0/LICENSE-MIT |
| web_atoms | 0.2.6 | MIT OR Apache-2.0 | rust/web_atoms-0.2.6/LICENSE-APACHE<br>rust/web_atoms-0.2.6/LICENSE-MIT |
| web_atoms | 0.3.0 | MIT OR Apache-2.0 | rust/web_atoms-0.3.0/LICENSE-APACHE<br>rust/web_atoms-0.3.0/LICENSE-MIT |
| webkit2gtk | 2.0.2 | MIT | rust/webkit2gtk-2.0.2/LICENSE |
| webkit2gtk-sys | 2.0.2 | MIT | rust/webkit2gtk-sys-2.0.2/LICENSE |
| webview2-com | 0.39.1 | MIT | common/MIT.txt |
| webview2-com-macros | 0.8.1 | MIT | common/MIT.txt |
| webview2-com-sys | 0.39.1 | MIT | common/MIT.txt |
| winapi | 0.3.9 | MIT/Apache-2.0 | rust/winapi-0.3.9/LICENSE-APACHE<br>rust/winapi-0.3.9/LICENSE-MIT |
| winapi-i686-pc-windows-gnu | 0.4.0 | MIT/Apache-2.0 | common/Apache-2.0.txt<br>common/MIT.txt |
| winapi-util | 0.1.11 | Unlicense OR MIT | rust/winapi-util-0.1.11/COPYING<br>rust/winapi-util-0.1.11/UNLICENSE<br>rust/winapi-util-0.1.11/LICENSE-MIT |
| winapi-x86_64-pc-windows-gnu | 0.4.0 | MIT/Apache-2.0 | common/Apache-2.0.txt<br>common/MIT.txt |
| window-vibrancy | 0.8.1 | Apache-2.0 OR MIT | rust/window-vibrancy-0.8.1/LICENSE-APACHE<br>rust/window-vibrancy-0.8.1/LICENSE.spdx<br>rust/window-vibrancy-0.8.1/LICENSE-MIT |
| windows | 0.62.2 | MIT OR Apache-2.0 | rust/windows-0.62.2/license-mit<br>rust/windows-0.62.2/license-apache-2.0 |
| windows-collections | 0.3.2 | MIT OR Apache-2.0 | rust/windows-collections-0.3.2/license-mit<br>rust/windows-collections-0.3.2/license-apache-2.0 |
| windows-core | 0.62.2 | MIT OR Apache-2.0 | rust/windows-core-0.62.2/license-mit<br>rust/windows-core-0.62.2/license-apache-2.0 |
| windows-future | 0.3.2 | MIT OR Apache-2.0 | rust/windows-future-0.3.2/license-mit<br>rust/windows-future-0.3.2/license-apache-2.0 |
| windows-implement | 0.60.2 | MIT OR Apache-2.0 | rust/windows-implement-0.60.2/license-mit<br>rust/windows-implement-0.60.2/license-apache-2.0 |
| windows-interface | 0.59.3 | MIT OR Apache-2.0 | rust/windows-interface-0.59.3/license-mit<br>rust/windows-interface-0.59.3/license-apache-2.0 |
| windows-link | 0.2.1 | MIT OR Apache-2.0 | rust/windows-link-0.2.1/license-mit<br>rust/windows-link-0.2.1/license-apache-2.0 |
| windows-numerics | 0.3.1 | MIT OR Apache-2.0 | rust/windows-numerics-0.3.1/license-mit<br>rust/windows-numerics-0.3.1/license-apache-2.0 |
| windows-result | 0.4.1 | MIT OR Apache-2.0 | rust/windows-result-0.4.1/license-mit<br>rust/windows-result-0.4.1/license-apache-2.0 |
| windows-strings | 0.5.1 | MIT OR Apache-2.0 | rust/windows-strings-0.5.1/license-mit<br>rust/windows-strings-0.5.1/license-apache-2.0 |
| windows-sys | 0.45.0 | MIT OR Apache-2.0 | rust/windows-sys-0.45.0/license-mit<br>rust/windows-sys-0.45.0/license-apache-2.0 |
| windows-sys | 0.61.2 | MIT OR Apache-2.0 | rust/windows-sys-0.61.2/license-mit<br>rust/windows-sys-0.61.2/license-apache-2.0 |
| windows-targets | 0.42.2 | MIT OR Apache-2.0 | rust/windows-targets-0.42.2/license-mit<br>rust/windows-targets-0.42.2/license-apache-2.0 |
| windows-threading | 0.2.1 | MIT OR Apache-2.0 | rust/windows-threading-0.2.1/license-mit<br>rust/windows-threading-0.2.1/license-apache-2.0 |
| windows-version | 0.1.7 | MIT OR Apache-2.0 | rust/windows-version-0.1.7/license-mit<br>rust/windows-version-0.1.7/license-apache-2.0 |
| windows_aarch64_gnullvm | 0.42.2 | MIT OR Apache-2.0 | rust/windows_aarch64_gnullvm-0.42.2/license-mit<br>rust/windows_aarch64_gnullvm-0.42.2/license-apache-2.0 |
| windows_aarch64_msvc | 0.42.2 | MIT OR Apache-2.0 | rust/windows_aarch64_msvc-0.42.2/license-mit<br>rust/windows_aarch64_msvc-0.42.2/license-apache-2.0 |
| windows_i686_gnu | 0.42.2 | MIT OR Apache-2.0 | rust/windows_i686_gnu-0.42.2/license-mit<br>rust/windows_i686_gnu-0.42.2/license-apache-2.0 |
| windows_i686_msvc | 0.42.2 | MIT OR Apache-2.0 | rust/windows_i686_msvc-0.42.2/license-mit<br>rust/windows_i686_msvc-0.42.2/license-apache-2.0 |
| windows_x86_64_gnu | 0.42.2 | MIT OR Apache-2.0 | rust/windows_x86_64_gnu-0.42.2/license-mit<br>rust/windows_x86_64_gnu-0.42.2/license-apache-2.0 |
| windows_x86_64_gnullvm | 0.42.2 | MIT OR Apache-2.0 | rust/windows_x86_64_gnullvm-0.42.2/license-mit<br>rust/windows_x86_64_gnullvm-0.42.2/license-apache-2.0 |
| windows_x86_64_msvc | 0.42.2 | MIT OR Apache-2.0 | rust/windows_x86_64_msvc-0.42.2/license-mit<br>rust/windows_x86_64_msvc-0.42.2/license-apache-2.0 |
| winnow | 0.5.40 | MIT | rust/winnow-0.5.40/LICENSE-MIT |
| winnow | 1.0.5 | MIT | rust/winnow-1.0.5/LICENSE-MIT |
| winreg | 0.56.0 | MIT | rust/winreg-0.56.0/LICENSE |
| wit-bindgen | 0.57.1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | rust/wit-bindgen-0.57.1/LICENSE-APACHE<br>rust/wit-bindgen-0.57.1/LICENSE-MIT<br>rust/wit-bindgen-0.57.1/LICENSE-Apache-2.0_WITH_LLVM-exception |
| writeable | 0.6.4 | Unicode-3.0 | rust/writeable-0.6.4/LICENSE |
| wry | 0.57.3 | Apache-2.0 OR MIT | rust/wry-0.57.3/LICENSE-APACHE<br>rust/wry-0.57.3/LICENSE.spdx<br>rust/wry-0.57.3/LICENSE-MIT |
| x11 | 2.21.0 | MIT | rust/x11-2.21.0/LICENSE-MIT |
| x11-dl | 2.21.0 | MIT | rust/x11-dl-2.21.0/LICENSE-MIT |
| yoke | 0.8.4 | Unicode-3.0 | rust/yoke-0.8.4/LICENSE |
| yoke-derive | 0.8.4 | Unicode-3.0 | rust/yoke-derive-0.8.4/LICENSE |
| zerofrom | 0.1.8 | Unicode-3.0 | rust/zerofrom-0.1.8/LICENSE |
| zerofrom-derive | 0.1.8 | Unicode-3.0 | rust/zerofrom-derive-0.1.8/LICENSE |
| zerotrie | 0.2.5 | Unicode-3.0 | rust/zerotrie-0.2.5/LICENSE |
| zerovec | 0.11.9 | Unicode-3.0 | rust/zerovec-0.11.9/LICENSE |
| zerovec-derive | 0.11.7 | Unicode-3.0 | rust/zerovec-derive-0.11.7/LICENSE |
| zlib-rs | 0.6.8 | Zlib | rust/zlib-rs-0.6.8/LICENSE |
| zmij | 1.0.23 | MIT | rust/zmij-1.0.23/LICENSE-MIT |

## Engines, model and fonts

| Component | Version | Licence | Text |
|---|---|---|---|
| xtb | 6.8.0 | LGPL-3.0-or-later | engines/xtb-6.8.0/COPYING<br>engines/xtb-6.8.0/COPYING.LESSER |
| mopac | 23.2.5 | Apache-2.0 | engines/mopac-23.2.5/LICENSE |
| autodock-vina | 1.2.7 | Apache-2.0 | engines/autodock-vina-1.2.7/LICENSE |
| llama.cpp | b12650 | MIT | engines/llama.cpp-b12650/LICENSE |
| Qwen3-4B-Instruct-2507 | Q4_K_M a06e946bb6b6 | Apache-2.0 | models/Qwen3-4B-Instruct-2507-Q4_K_M_a06e946bb6b6/LICENSE |
| mopac/_openmp_mutex | 4.5 | BSD-3-Clause | engines/mopac/_openmp_mutex-4.5/LICENSE |
| mopac/libblas | 3.11.0 | BSD-3-Clause | engines/mopac/libblas-3.11.0/LICENSE.txt |
| mopac/libgcc | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 AND LGPL-2.1-or-later (libquadmath) | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt<br>common/LGPL-2.1-or-later.txt |
| mopac/libgfortran | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt |
| mopac/libgfortran5 | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt |
| mopac/libgomp | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt |
| mopac/liblapack | 3.11.0 | BSD-3-Clause | engines/mopac/liblapack-3.11.0/LICENSE.txt |
| mopac/libopenblas | 0.3.34 | BSD-3-Clause | engines/mopac/libopenblas-0.3.34/LICENSE<br>engines/mopac/libopenblas-0.3.34/lapack-netlib/LICENSE |
| xtb/_openmp_mutex | 4.5 | BSD-3-Clause | engines/xtb/_openmp_mutex-4.5/LICENSE |
| xtb/dftd4 | 4.3.1 | LGPL-3.0-or-later | engines/xtb/dftd4-4.3.1/COPYING<br>engines/xtb/dftd4-4.3.1/COPYING.LESSER |
| xtb/jonquil | 0.3.2 | Apache-2.0 OR MIT | engines/xtb/jonquil-0.3.2/LICENSE-Apache<br>engines/xtb/jonquil-0.3.2/LICENSE-MIT |
| xtb/libblas | 3.11.0 | BSD-3-Clause | engines/xtb/libblas-3.11.0/LICENSE.txt |
| xtb/libgcc | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 AND LGPL-2.1-or-later (libquadmath) | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt<br>common/LGPL-2.1-or-later.txt |
| xtb/libgfortran | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt |
| xtb/libgfortran5 | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt |
| xtb/libgomp | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 | common/GCC-exception-3.1.txt<br>common/GPL-3.0-only.txt |
| xtb/liblapack | 3.11.0 | BSD-3-Clause | engines/xtb/liblapack-3.11.0/LICENSE.txt |
| xtb/libopenblas | 0.3.34 | BSD-3-Clause | engines/xtb/libopenblas-0.3.34/LICENSE<br>engines/xtb/libopenblas-0.3.34/lapack-netlib/LICENSE |
| xtb/mctc-lib | 0.7.0 | Apache-2.0 | engines/xtb/mctc-lib-0.7.0/LICENSE |
| xtb/multicharge | 0.6.0 | Apache-2.0 | engines/xtb/multicharge-0.6.0/LICENSE |
| xtb/simple-dftd3 | 1.7.0 | LGPL-3.0-or-later | engines/xtb/simple-dftd3-1.7.0/COPYING<br>engines/xtb/simple-dftd3-1.7.0/COPYING.LESSER |
| xtb/tblite | 0.8.0 | LGPL-3.0-or-later | engines/xtb/tblite-0.8.0/COPYING<br>engines/xtb/tblite-0.8.0/COPYING.LESSER |
| xtb/toml-f | 0.5.2 | Apache-2.0 OR MIT | engines/xtb/toml-f-0.5.2/LICENSE-Apache<br>engines/xtb/toml-f-0.5.2/LICENSE-MIT |
| IBM-Plex-Sans-Thai | 1.1.0 | OFL-1.1 | fonts/IBM-Plex-Sans-Thai-1.1.0/OFL.txt |
| IBM-Plex-Sans | 2.0.0 | OFL-1.1 | fonts/IBM-Plex-Sans-2.0.0/OFL.txt |
| IBM-Plex-Sans-JP | 3.0.0 | OFL-1.1 | fonts/IBM-Plex-Sans-JP-3.0.0/OFL.txt |
| IBM-Plex-Sans-KR | 1.1.0 | OFL-1.1 | fonts/IBM-Plex-Sans-KR-1.1.0/OFL.txt |
| IBM-Plex-Sans-SC | 1.1.0 | OFL-1.1 | fonts/IBM-Plex-Sans-SC-1.1.0/OFL.txt |

## Data and code adapted into MoleculeForge's sources

| Component | Version | Licence | Used for | Text |
|---|---|---|---|---|
| s-dftd3 | 1.7.0 | LGPL-3.0-or-later | Grimme's D3 reference data (C6 references, radii, damping parameters) in `mfcompute/qc/data/d3.npz`, a separate, replaceable data file built by `scripts/build_d3_data.py` | adapted/s-dftd3-1.7.0/COPYING<br>adapted/s-dftd3-1.7.0/COPYING.LESSER |
| mctc-lib | 0.7.0 | Apache-2.0 | covalent radii in `mfcompute/qc/data/d3.npz` | adapted/mctc-lib-0.7.0/LICENSE |
| pyscf-properties | 4eee5a4 | Apache-2.0 | GIAO NMR shielding code adapted in `mfcompute/qc/nmr.py` (from `pyscf/prop/nmr/rhf.py` and `rks.py`) | adapted/pyscf-properties-4eee5a4/LICENSE |
| basis_set_exchange | 0.12 | BSD-3-Clause | Binning–Curtiss 641 basis set data in `mfcompute/qc/gaussian_basis.py` | adapted/basis_set_exchange-0.12/LICENSE |

## Android app (Maven)

| Component | Version | Licence | Text |
|---|---|---|---|
| androidx.activity:activity-ktx | 1.13.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.activity:activity | 1.13.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.annotation:annotation-experimental | 1.4.1 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.annotation:annotation-jvm | 1.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.annotation:annotation | 1.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.arch.core:core-common | 2.2.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.arch.core:core-runtime | 2.2.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.collection:collection-jvm | 1.4.2 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.collection:collection | 1.4.2 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.compose.runtime:runtime-annotation-android | 1.9.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.compose.runtime:runtime-annotation | 1.9.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.concurrent:concurrent-futures | 1.1.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.core:core-ktx | 1.19.1 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.core:core-viewtree | 1.0.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.core:core | 1.19.1 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.interpolator:interpolator | 1.0.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-common-jvm | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-common | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-livedata-core | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-runtime-android | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-runtime-ktx-android | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-runtime-ktx | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-runtime | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-viewmodel-android | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-viewmodel-ktx | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-viewmodel-savedstate-android | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-viewmodel-savedstate | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.lifecycle:lifecycle-viewmodel | 2.10.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.navigationevent:navigationevent-android | 1.0.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.navigationevent:navigationevent | 1.0.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.profileinstaller:profileinstaller | 1.4.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.savedstate:savedstate-android | 1.4.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.savedstate:savedstate-ktx | 1.4.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.savedstate:savedstate | 1.4.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.startup:startup-runtime | 1.1.1 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.tracing:tracing | 1.2.0 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.versionedparcelable:versionedparcelable | 1.1.1 | Apache-2.0 | common/Apache-2.0.txt |
| androidx.webkit:webkit | 1.18.0 | Apache-2.0 | common/Apache-2.0.txt |
| com.google.guava:listenablefuture | 1.0 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlin:kotlin-stdlib | 2.2.10 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlinx:kotlinx-coroutines-android | 1.9.0 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlinx:kotlinx-coroutines-bom | 1.9.0 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlinx:kotlinx-coroutines-core-jvm | 1.9.0 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlinx:kotlinx-coroutines-core | 1.9.0 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlinx:kotlinx-serialization-bom | 1.7.3 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlinx:kotlinx-serialization-core-jvm | 1.7.3 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains.kotlinx:kotlinx-serialization-core | 1.7.3 | Apache-2.0 | common/Apache-2.0.txt |
| org.jetbrains:annotations | 23.0.0 | Apache-2.0 | common/Apache-2.0.txt |
| org.jspecify:jspecify | 1.0.0 | Apache-2.0 | common/Apache-2.0.txt |
