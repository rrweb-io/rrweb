<p align="center">
  <a href="https://rrweb.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/rrweb-logo-dark.svg">
      <img alt="rrweb" src=".github/assets/rrweb-logo-light.svg" width="220">
    </picture>
  </a>
</p>

<h3 align="center">See what your users saw</h3>

<p align="center">
  Open source session replay. rrweb records a page as JSON events and rebuilds it for replay, live or later.
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="https://rrweb.com/docs/guide">Guide</a> ·
  <a href="https://rrweb.com/docs/recipes/">Recipes</a> ·
  <a href="https://rrweb.com/docs/cloud/">rrweb Cloud</a> ·
  <a href="https://join.slack.com/t/rrweb/shared_invite/zt-41pxl6epj-~N2YyGQxvI5r3V6d59it8w">Slack</a> ·
  <a href="./README.zh_CN.md">中文</a>
</p>

<p align="center">
  <b>Run it yourself for free, or start on <a href="https://rrweb.com/signup">rrweb Cloud</a> with $50 of free usage every month.</b>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rrweb/record"><img alt="npm version" src="https://img.shields.io/npm/v/%40rrweb%2Frecord"></a>
  <a href="https://www.npmjs.com/package/rrweb"><img alt="rrweb npm downloads in the last 12 months" src="https://img.shields.io/npm/dy/rrweb?label=downloads"></a>
  <img alt="@rrweb/record bundle size" src="https://img.shields.io/bundlejs/size/%40rrweb/record?label=record%20size">
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <img src=".github/assets/rrweb-demo.gif" width="100%" alt="A task board being recorded, beside its replay in rrweb-player. Someone drags a card to Done and adds a new card, and the player shows the same steps while the recorded events stream below as JSON. Then the player is rewound and shows the drag again.">
</p>

<p align="center"><sub>rrweb records the page on the left as events. The player rebuilds it, so you can go back to any moment. JSON shortened.</sub></p>

rrweb takes a snapshot of the page, then records each DOM change, click, scroll and input as an event. The player rebuilds the page from those events, so you can pause a replay and inspect real HTML and CSS.

rrweb [powers session replay](#powered-by-rrweb) at Sentry, PostHog, Datadog, Mixpanel, Amplitude, New Relic and Pendo.

## Quick start

### 1. Record a page

```sh
npm install @rrweb/record
```

```js
import { record } from '@rrweb/record';

const events = [];

const stopRecording = record({
  emit(event) {
    events.push(event);
  },
});
```

Call `stopRecording()` to end the recording.

### 2. Replay it

```sh
npm install rrweb-player
```

```js
import rrwebPlayer from 'rrweb-player';
import 'rrweb-player/dist/style.css';

new rrwebPlayer({
  target: document.getElementById('replay'),
  props: { events },
});
```

The player needs at least two events. To build your own controls, use [`@rrweb/replay`](packages/replay).

### 3. Choose where to store recordings

Events are plain JSON, so you can send them to any server and database. The guide shows how to [send events in batches](guide.md#record), and the recipes cover [reducing storage size](docs/recipes/optimize-storage.md) and [loading long recordings in pages](docs/recipes/pagination.md).

## rrweb Cloud

If you do not want to run your own backend, [rrweb Cloud](https://rrweb.com) stores and indexes recordings for you. You search and replay them in a dashboard or through an API, and the event format is the same as in the open source packages.

The first $50 of usage is free every month. **After that, what you pay goes to the team that develops rrweb, so we can keep building it.** See [pricing](https://rrweb.com/pricing).

[Create a public API key](https://app.rrweb.com/api-keys), then replace `record()` with the browser client:

```sh
npm install @rrweb/browser-client
```

```js
import { start } from '@rrweb/browser-client';

start({
  publicApiKey: 'your-public-api-key',
  maskAllInputs: true,
});
```

Public keys can send recordings but cannot read them. See the [Cloud quickstart](https://rrweb.com/docs/cloud/quickstart) and [how to migrate an existing recorder](https://rrweb.com/docs/cloud/existing-rrweb).

## Protect private data

Set privacy rules before you record real users. By default, `record()` masks password inputs and **records everything else people type**. The [rrweb Cloud browser client](https://rrweb.com/docs/cloud/browser-client) also masks text typed into other form fields by default.

Mask every form field that takes text:

```js
record({
  emit(event) {
    events.push(event);
  },
  maskAllInputs: true,
});
```

Then mark sensitive parts of your HTML. These two classes work without any setup:

```html
<p class="rr-mask">Replaced with asterisks</p>
<div class="rr-block">
  Left out, and replayed as an empty box of the same size
</div>
```

To match elements you already have, pass CSS selectors to `maskTextSelector` and `blockSelector`.

These settings do not hide everything. rrweb still records:

- Page URLs and titles
- Text you have not masked, including text typed into `contenteditable` elements
- HTML attributes such as `placeholder` and `title`
- Dropdown option labels, radio button and checkbox values, and hidden inputs

Block any part of the page that holds sensitive data, and keep it out of URLs and page titles. Then make a test recording and check what it contains. See the [privacy recipe](docs/recipes/privacy.md) for every option.

## What you can build

- Add session replay to your own product with [`rrweb-player`](packages/rrweb-player) or a [custom player](docs/recipes/customize-replayer.md).
- Watch a session as it happens with [live mode](docs/recipes/live-mode.md).
- Debug with [console output](docs/recipes/console.md) and [network requests](docs/recipes/network.md) recorded beside the page.
- Mark moments with [captions and timeline markers](docs/recipes/annotations.md) or [custom events](docs/recipes/custom-event.md).
- Capture [canvas content](docs/recipes/canvas.md) and [cross-origin iframes](docs/recipes/cross-origin-iframes.md).
- [Export a recording to video](docs/recipes/export-to-video.md).

## Use rrweb with coding agents

The [`rrweb-proof` skill](skills/rrweb-proof) has a coding agent record its frontend change, check the replay and attach it to the pull request. It uses an rrweb Cloud account.

```sh
npx skills add rrweb-io/rrweb --skill rrweb-proof
```

Agents can read the documentation index at [rrweb.com/docs/llms.txt](https://rrweb.com/docs/llms.txt).

## Packages

| Package                                            | Use it to                                             |
| -------------------------------------------------- | ----------------------------------------------------- |
| [`@rrweb/record`](packages/record)                 | Record a page                                         |
| [`@rrweb/replay`](packages/replay)                 | Replay events with your own controls                  |
| [`rrweb-player`](packages/rrweb-player)            | Replay events with a ready-made player                |
| [`@rrweb/browser-client`](packages/browser-client) | Record to rrweb Cloud                                 |
| [`@rrweb/all`](packages/all)                       | Import record, replay and the packer from one package |
| [`rrweb-snapshot`](packages/rrweb-snapshot)        | Turn a page into serializable data and back           |
| [`rrvideo`](packages/rrvideo)                      | Convert a recording to video                          |
| [`@rrweb/cli`](packages/cli)                       | Share Cloud replays on pull requests                  |

The [packages directory](packages) lists the rest, including [plugins](packages/plugins). The original `rrweb` package is deprecated. Use `@rrweb/record` and `@rrweb/replay` in new projects.

You can also load rrweb [from a CDN without a bundler](guide.md#2-browser-without-bundler-no-build). rrweb needs `MutationObserver`, so it does not support Internet Explorer 11 or earlier.

## How it works

These documents explain the design:

- [Serialization](docs/serialization.md) turns the DOM into data.
- [Incremental snapshots](docs/observer.md) record what changes.
- [Replay](docs/replay.md) schedules and applies events.
- [The sandbox](docs/sandbox.md) isolates the replayed page in an iframe.

For an overview, watch [Hacking the browser to digital twin your users](https://youtu.be/cWxpp9HwLYw).

## Roadmap

### In progress

- Mobile recording for Android, iOS, React Native and Flutter
- Privacy attributes for your HTML, and a [recorder setting with stronger masking](https://github.com/rrweb-io/rrweb/pull/2019)
- A token-efficient replay format for AI
- [Click tracking](https://github.com/rrweb-io/rrweb/pull/1914) for heatmaps
- [Stylesheets, images and media saved with the recording](https://github.com/rrweb-io/rrweb/pull/1475), so old replays keep working when a site changes
- [Smaller recordings](https://github.com/rrweb-io/rrweb/pull/1933) of pages that change often
- [Control over which sites can send and receive recordings](https://github.com/rrweb-io/rrweb/pull/1991) in cross-origin iframes
- A new player with [timeline markers](https://github.com/rrweb-io/rrweb/pull/1954) and [zoom](https://github.com/rrweb-io/rrweb/pull/2043)
- A [playground](https://github.com/rrweb-io/rrweb/pull/2030) for trying recorder options in the browser

### Planned

- Faster loading and seeking in long replays
- A new way to record canvas
- Support for CSS animations and the JavaScript Animation API
- OpenTelemetry integration
- React component context for AI agents

To help with any of these, comment on the pull request or [open an issue](https://github.com/rrweb-io/rrweb/issues).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) to set up the project, run the tests and open a pull request. Report bugs in [GitHub issues](https://github.com/rrweb-io/rrweb/issues) and vulnerabilities through the [security policy](SECURITY.md). Ask questions in [Slack](https://join.slack.com/t/rrweb/shared_invite/zt-41pxl6epj-~N2YyGQxvI5r3V6d59it8w).

<a name="whos-using-rrweb"></a>

## Powered by rrweb

<table>
  <tr>
    <td align="center">
      <a href="http://www.smartx.com/" target="_blank">
        <img width="195px" src="https://raw.githubusercontent.com/rrweb-io/web/HEAD/static/logos/smartx.png" alt="SmartX">
      </a>
    </td>
    <td align="center">
      <a href="https://posthog.com?utm_source=rrweb&utm_medium=sponsorship&utm_campaign=open-source-sponsorship" target="_blank">
        <img width="195px" src="https://rrweb.com/posthog.png" alt="PostHog">
      </a>
    </td>
    <td align="center">
      <a href="https://statcounter.com/session-replay/" target="_blank">
        <img width="195px" src="https://statcounter.com/images/logo-statcounter-arc-blue.svg">
      </a>
    </td>
    <td align="center">
      <a href="https://recordonce.com/" target="_blank">
        <img width="195px" alt="Smart screen recording for SaaS" src="https://uploads-ssl.webflow.com/5f3d133183156245630d4446/5f3d1940abe8db8612c23521_Record-Once-logo-554x80px.svg">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://sentry.io" target="_blank">
        <img width="195px" src="https://rrweb.com/sentry.png" alt="Sentry">
      </a>
    </td>
    <td align="center">
      <a href="https://www.pendo.io" target="_blank">
        <img width="195px" src="https://rrweb.com/pendo.png" alt="Pendo">
      </a>
    </td>
    <td align="center">
      <a href="https://mixpanel.com" target="_blank">
        <img width="195px" src="https://rrweb.com/mixpanel.png" alt="Mixpanel">
      </a>
    </td>
    <td align="center">
      <a href="https://www.datadoghq.com" target="_blank">
        <img width="195px" src="https://rrweb.com/datadog.png" alt="Datadog">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://amplitude.com" target="_blank">
        <img width="195px" src="https://rrweb.com/amplitude.png" alt="Amplitude">
      </a>
    </td>
    <td align="center">
      <a href="https://newrelic.com" target="_blank">
        <img width="195px" src="https://rrweb.com/new%20relic.png" alt="New Relic">
      </a>
    </td>
    <td align="center">
      <a href="https://cux.io" target="_blank">
        <img style="padding: 8px" alt="The first ever UX automation tool" width="195px" src="https://cux.io/cux-logo.svg">
      </a>
    </td>
    <td align="center">
      <a href="https://remsupp.com" target="_blank">
        <img style="padding: 8px" alt="Remote Access & Co-Browsing" width="195px" src="https://remsupp.com/images/logo.png">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://highlight.io" target="_blank">
        <img style="padding: 8px" alt="The open source, fullstack Monitoring Platform." width="195px" src="https://github.com/highlight/highlight/raw/main/highlight.io/public/images/logo.png">
      </a>
    </td>
    <td align="center">
      <a href="https://analyzee.io" target="_blank">
        <img style="padding: 8px" alt="Comprehensive data analytics platform that empowers businesses to gain valuable insights and make data-driven decisions." width="195px" src="https://analyzee.io/img/analyzee-main-logo.webp">
      </a>
    </td>
    <td align="center">
      <a href="https://requestly.io" target="_blank">
        <img style="padding: 8px" alt="Intercept, Modify, Record & Replay HTTP Requests." width="195px" src="https://github.com/requestly/requestly/assets/16779465/652552db-c867-44cb-9bb5-94a2026e04ca">
      </a>
    </td>
    <td align="center">
      <a href="https://gleap.io" target="_blank">
        <img style="padding: 8px" alt="In-app bug reporting & customer feedback platform." width="195px" src="https://assets-global.website-files.com/6506f3f29c68b1724807619d/6506f56010237164c6306591_GleapLogo.svg">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://uxwizz.com" target="_blank">
        <img style="padding: 8px" alt="Self-hosted website analytics with heatmaps and session recordings." width="195px" src="https://github.com/UXWizz/public-files/raw/main/assets/logo.png">
      </a>
    </td>
    <td align="center">
      <a href="https://www.howdygo.com" target="_blank">
        <img style="padding: 8px" alt="Interactive product demos for small marketing teams" width="195px" src="https://assets-global.website-files.com/650afb446f1dd5bd410f00cc/650b2cec6188ff54dd9b01e1_Logo.svg">
      </a>
    </td>
  </tr>
</table>

## Sponsors

[Become a sponsor](https://opencollective.com/rrweb#sponsor) and get your logo on our README on GitHub with a link to your site.

### Gold Sponsors 🥇

<div dir="auto">

<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/0/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/0/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/1/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/1/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/2/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/2/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/3/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/3/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/4/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/4/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/5/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/5/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/6/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/6/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>

</div>

### Silver Sponsors 🥈

<div dir="auto">

<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/0/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/0/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/1/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/1/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/2/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/2/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/3/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/3/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/4/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/4/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/5/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/5/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/6/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/6/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>

</div>

### Bronze Sponsors 🥉

<div dir="auto">

<a href="https://opencollective.com/rrweb/tiers/sponsors/0/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/0/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/1/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/1/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/2/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/2/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/3/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/3/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/4/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/4/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/5/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/5/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/6/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/6/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/7/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/7/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/8/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/8/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>

</div>

### Backers

<a href="https://opencollective.com/rrweb#sponsor" rel="nofollow"><img src="https://opencollective.com/rrweb/tiers/backers.svg?avatarHeight=36"></a>

### Infrastructure Sponsors

<a href="https://www.blacksmith.sh/" rel="nofollow sponsored">
  <img src="https://gist.githubusercontent.com/Juice10/63574f35f5095c56cb74539a07588f5f/raw/5955900a42c62a479ae8f561e57e78aa8edbbc7a/blacksmith-powered.png" alt="CI powered by Blacksmith" width="270">
</a>

## Core team

<table>
  <tr>
    <td align="center">
      <a href="https://github.com/juice10">
        <img
          src="https://avatars.githubusercontent.com/u/4106?s=100"
          width="100px;"
          alt="Justin Halsall"
        />
        <br /><sub><b>Juice10</b></sub>
        <br /><sub>open for rrweb consulting</sub>
      </a>
    </td>
    <td align="center">
      <a href="https://github.com/eoghanmurray">
        <img
          src="https://avatars.githubusercontent.com/u/156780?s=100"
          width="100px;"
          alt=""
        />
        <br /><sub><b>eoghanmurray</b></sub>
        <br /><br />
      </a>
    </td>
    <td align="center">
      <a href="https://github.com/YunFeng0817">
        <img
          src="https://avatars.githubusercontent.com/u/27533910?s=100"
          width="100px;"
          alt=""
        />
        <br /><sub><b>Yun Feng</b></sub>
        <br /><br />
      </a>
    </td>
    <td align="center">
      <a href="https://github.com/roggernaut">
        <img
          src="https://avatars.githubusercontent.com/u/8107206?s=100"
          width="100px;"
          alt=""
        />
        <br /><sub><b>roggernaut</b></sub>
        <br /><br />
      </a>
    </td>
  </tr>
</table>

This project is tested with BrowserStack.

## License

[MIT](LICENSE)
