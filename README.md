# ildevice-homey

Turns [ildevice](https://github.com/3735943886/ildevice) (IL) descriptors into Homey devices, for any
producer. A device publishes a descriptor of its properties; this library builds the Homey device, its
capabilities and Flow cards from it, with no per-device configuration.

It holds a TypeScript library and **IL Device** (`dev.ildevice.mqtt`), a Homey Pro app that reads IL
over MQTT.

## Library

| export | what it does |
|---|---|
| `ildevice-homey/core` | Descriptors, values, write checks and IL topics. Pure: no transport, clock or Homey. |
| `ildevice-homey/homey` | `planHomey(descriptor)`: the Homey class, capabilities with all their options, and the writes. No SDK. |
| `ildevice-homey/runtime` | `Hub`: devices, pairing and Flow cards, using the Homey SDK only through the interfaces in `sdk.ts`. |
| `ildevice-homey/mqtt` | `link()`: a client of an MQTT broker, or a broker inside the app (`mqtt` and `aedes`, optional peers). |
| `capabilities/`, `flow/flow.json` | The custom capabilities and Flow cards, which an app puts in its manifest at build time. |

Some notes on the mapping:

- Roles become Homey's own capabilities (`onoff`, `dim`, `target_temperature`, `measure_power`, alarms
  and so on). Other properties become the custom `il_*` capabilities.
- `config` properties come last on the device. Properties that are `diagnostic`, or not enabled by
  default, are left out. Their Flow cards still list them.
- Events are Flow triggers only, and images are not shown.
- Flow cards go by the type of a property (on/off, option, number), not by the kind of device, so a new device
  needs no new card. The device says which properties and options a card lists.
- A device's first report after a start triggers no Flow, nor does it count as coming online or going offline.
- A capability added later comes last, because moving one would remove others with their Flows and
  Insights.
- Names of properties and their values come from catalogs that the app passes in (`translations`,
  `language`). Without one, the descriptor's names are shown.

## IL Device app

`app/` is the app in the Homey App Store. In its settings you choose whether Homey connects to your
broker or is the broker, and which topic prefixes it reads. Each prefix is mapped on its own, so a
device's key is `<prefix>/<id>`. The settings page also shows `mosquitto_pub` commands to try it with
a demo lamp.

```sh
app/build.sh <directory outside this repository>   # then, in that directory: homey app install
```

## Development

```sh
npm install && npm run check && npm test   # needs an ildevice checkout: ../ildevice or $ILDEVICE
```

The tests take conformance vectors from the ildevice commit pinned in `package.json`. They also check
every plan with `homey-lib`.

## Licence

[GPL-2.0-or-later](LICENSE). The IL Device app in `app/` ships a copy of
[ildevice-translations](https://github.com/3735943886/ildevice-translations), itself GPL-2.0-or-later, in
`app/translations/`.
The library holds no translations; an app gives them to it. Fix a name in ildevice-translations, then run
`node tools/sync-translations.mjs`.

The app's device icons in `app/drivers/il/assets/icons/` are from
[Material Design Icons](https://github.com/Templarian/MaterialDesign-SVG) by Pictogrammers, unedited, under
the Apache License 2.0 (see the `LICENSE` and `SOURCE.json` there). The app is distributed with them under
GPL-3.0, which GPL-2.0-or-later allows.
