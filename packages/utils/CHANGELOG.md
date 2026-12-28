# @rrweb/utils

## 2.4.2

## 2.4.1

## 2.4.0

### Patch Changes

- [#1770](https://github.com/rrweb-io/rrweb/pull/1770) [`15f2a02`](https://github.com/rrweb-io/rrweb/commit/15f2a02c452ad121570e6624d70e983bc21a6155) Thanks [@heathdutton](https://github.com/heathdutton)! - Remove the temporary iframe used by `getUntaintedPrototype` when it bails out early or throws, so it no longer leaks into the page

## 2.3.1

## 2.3.0

## 2.2.2

## 2.2.1

### Patch Changes

- [#1633](https://github.com/rrweb-io/rrweb/pull/1633) [`2bc4f89`](https://github.com/rrweb-io/rrweb/commit/2bc4f89beb7f99a987817703031e3a15c75d0c10) Thanks [@pauldambra](https://github.com/pauldambra)! - AngularJS: Load unpatched versions of browser APIs from the `zone` object when present (Angular monkeypatches them), so we don't need to apply our own monkeypatch avoidance mechanism.

## 2.2.0

### Patch Changes

- [#1971](https://github.com/rrweb-io/rrweb/pull/1971) [`235ae85`](https://github.com/rrweb-io/rrweb/commit/235ae85e501bae64db7a46b2a773b8390737822c) Thanks [@eoghanmurray](https://github.com/eoghanmurray)! - Fix record-side memory leaks and duplicate mutation emission:

  - Stopping a recording now releases the root document's mutation buffer and observer — previously the document observer was only disconnected, so each start/stop cycle leaked one buffer — and removes the cross-origin iframe `message` listener.
  - A same-origin iframe is observed once instead of re-observed on every full snapshot (`checkoutEveryNth`/`checkoutEveryNms`/manual `takeFullSnapshot`), so a single iframe mutation is no longer emitted once per checkout; its observers are also released when the iframe is removed or navigates away.
  - The untainted-`MutationObserver` helper iframe used on WebKit/Safari is reference-counted, so it is torn down only when the last observer stops and will get rebuilt for a later recording.

## 2.1.7

## 2.1.6

## 2.1.5

## 2.1.4

## 2.1.3

## 2.1.2

## 2.1.1

## 2.1.0

## 2.0.1

### Patch Changes

- [#1854](https://github.com/rrweb-io/rrweb/pull/1854) [`5f52d63`](https://github.com/rrweb-io/rrweb/commit/5f52d63636b3246bd5b6ba99a93cba41c5d981cb) Thanks [@eoghanmurray](https://github.com/eoghanmurray)! - Fix broken MutationObserver in Webkit/Safari when a webpage has been monkey patched by a 3rd party library

## 2.0.0

### Patch Changes

- [#1840](https://github.com/rrweb-io/rrweb/pull/1840) [`6db8f71`](https://github.com/rrweb-io/rrweb/commit/6db8f71033ec289e4550f76b4864b94c118d9ea5) Thanks [@Juice10](https://github.com/Juice10)! - Add the rrweb browser client package and move `nowTimestamp` into `@rrweb/utils` so the client can avoid importing through `rrweb/utils`.

- [#1631](https://github.com/rrweb-io/rrweb/pull/1631) [`88ea2d0`](https://github.com/rrweb-io/rrweb/commit/88ea2d05c1869026111c91f7aa14ea7a7193fcd8) Thanks [@pauldambra](https://github.com/pauldambra)! - Move patch function into @rrweb/utils to improve bundling

- [#1704](https://github.com/rrweb-io/rrweb/pull/1704) [`33e01f5`](https://github.com/rrweb-io/rrweb/commit/33e01f5f005580cbab23d2d4c60dd25c0245d8f0) Thanks [@eoghanmurray](https://github.com/eoghanmurray)! - Provide a /umd/ output folder alongside the /dist/ one so that we can serve UMD (Universal Module Definition) files with a .js extension, without upsetting expectations set by package.json that all .js files in /dist/ are modules

- [#1509](https://github.com/rrweb-io/rrweb/pull/1509) [`be6bf52`](https://github.com/rrweb-io/rrweb/commit/be6bf52c248c35de1b3491e3a3440ff61f876414) Thanks [@Juice10](https://github.com/Juice10)! - Reverse monkey patch built in methods to support LWC (and other frameworks like angular which monkey patch built in methods).

- [#1763](https://github.com/rrweb-io/rrweb/pull/1763) [`6388fb5`](https://github.com/rrweb-io/rrweb/commit/6388fb5a468e1a860ab8bb5c6826c811dcc3100c) Thanks [@wfk007](https://github.com/wfk007)! - fix: wujie monkeypatches ownerDocument

## 2.0.0-alpha.20

### Patch Changes

- [#1763](https://github.com/rrweb-io/rrweb/pull/1763) [`6388fb5`](https://github.com/rrweb-io/rrweb/commit/6388fb5a468e1a860ab8bb5c6826c811dcc3100c) Thanks [@wfk007](https://github.com/wfk007)! - fix: wujie monkeypatches ownerDocument

## 2.0.0-alpha.19

### Patch Changes

- [#1631](https://github.com/rrweb-io/rrweb/pull/1631) [`88ea2d0`](https://github.com/rrweb-io/rrweb/commit/88ea2d05c1869026111c91f7aa14ea7a7193fcd8) Thanks [@pauldambra](https://github.com/pauldambra)! - Move patch function into @rrweb/utils to improve bundling

## 2.0.0-alpha.17

### Patch Changes

- [#1509](https://github.com/rrweb-io/rrweb/pull/1509) [`be6bf52`](https://github.com/rrweb-io/rrweb/commit/be6bf52c248c35de1b3491e3a3440ff61f876414) Thanks [@Juice10](https://github.com/Juice10)! - Reverse monkey patch built in methods to support LWC (and other frameworks like angular which monkey patch built in methods).
