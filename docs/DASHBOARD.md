# Automatic Smarther panel

Install and configure the integration normally. **Smarther** then appears in
Home Assistant's sidebar automatically, including on existing installations after
updating to a version with this feature. No dashboard creation, resource
registration, YAML import or extra card installation is required.

The integration serves its own local JavaScript and registers the panel through
Home Assistant's documented `panel_custom.async_register_panel()` interface.
It does not write dashboard/resource storage or overwrite user dashboards.

## Visibility

Each device's Options include **Show this thermostat in the Smarther panel**,
which defaults to **on**. Turn it off to hide that thermostat. When every
thermostat is hidden (or unloaded), the shared sidebar entry is removed. Showing
or loading any visible thermostat restores it. Repeated setup/reload creates
one shared entry, not one duplicate per thermostat.

The flag changes presentation only. It does not reconnect MQTT, enable thermostat
commands, issue Boost or modify setpoints. Command permission remains the
separate **Allow thermostat commands** option, off by default. Changing that
command option retains the integration's normal reload behavior.

Multiple visible thermostats appear as separate widgets on the same page. The
panel resolves registry IDs for each config entry, excludes hidden/disabled
entities, and filters every entity against the signed-in user's read permissions.
A user without access to a thermostat cannot obtain its mapping through the panel
API. Home Assistant also enforces service authorization when a command is sent.
Registry/visibility metadata refreshes while the panel is open, at most every
30 seconds; normal entity-state updates remain live. If the last device is
hidden, the menu entry is removed immediately.

## Thermostat face and statistics

![Smarther thermostat in Manual mode](images/screenshots/overview-main-desktop.png)

The screenshots in this guide use synthetic devices and readings in an isolated
browser environment.

The compact face follows the original Smarther card's visual structure: a large
thermostat dial with current temperature, a setpoint below it, a narrow Boost
indicator and a column of shortcuts. The shortcuts switch locally between the
dial, temperature, humidity, program, Boost, heating statistics and information.
The red vertical Boost bar drains from the top as the reported end time approaches,
on an explicit 0–90 minute scale (the bridge does not report the original duration).
It refreshes every 15 seconds, even while editing a setpoint, and empties when
Boost ends or its telemetry is missing, stale or unavailable. It is independent
of the local duration selector. Each visible configured device gets its own card.
Switching views never calls a thermostat service or creates HA helper entities.

The appearance is inspired by the native HA thermostat and the original YAML
card. It is implemented as a self-contained component instead of patching the
native card's internal CSS. It looks and works the same on direct/cold entry and
after visiting a dashboard; no dashboard-runtime prerequisite or third-party
frontend package is required.

### Manual temperature and mode changes

Use **+** or **−** to adjust the target. In Manual, the panel sends the final
changed value once, two seconds after the last press. From Off or Auto the
same gesture switches to Manual when a heating report includes both mode and
target and the heating protection temperature is known. The panel calls
`climate.set_temperature` once. The command carries both Manual mode and
the chosen temperature. The selected mode follows thermostat telemetry.

The buttons use the Home Assistant target step (0.1 °C for this integration).
The thermostat's own touch controls can use a different step. The integration
accepts targets in the range 8–30 °C and learns each device's heating protection
temperature from a HEATING / PROTECTION report. At that temperature a V1 can
enter Off even when commanded to Manual. Both the native climate service and
the panel therefore require a higher Manual target while that limit is known.
A scheduled Auto target can equal protection and still be Auto. A subsequent
live heating report confirming Manual at or below an old limit supersedes it.

To resume a previous target, choose **Heat**. Only a live report containing
HEATING, MANUAL and a valid target establishes a resume value. Auto and Boost
keep their own targets. After restart the integration waits for fresh Manual
evidence. If none is available, choose a temperature instead. With an unknown
protection temperature (for example after restarting in Auto), incomplete
heating telemetry, or Boost, use **Switch to Manual** to confirm the adjustment.
Choose a value above the device's configured protection temperature.

Typing alone never sends. In Manual, Enter commits and leaving the field
starts the two-second delay. In other modes, confirm a typed value with
**Switch to Manual**. **Heat** also applies a pending edit. Reverting the edit,
changing mode, hiding or leaving the panel cancels a scheduled adjustment.

There is no normal Apply row, countdown or visible status text for Manual
adjustments. During the service call and up to 20 seconds of confirmation
waiting, the requested target stays visible with subdued styling and target
editing is disabled. Other mode actions remain available once the service
call returns. A single subtle one-second highlight appears only after a new
live heating report confirms Manual and the matching target together.
Reduced motion uses a stationary highlight. A retained snapshot can initialize
the display. After live telemetry starts, late retained snapshots are ignored.
Complete live reports are processed in arrival order because the integration
has no reliable sequence number for them.
A service return alone is not device confirmation, and a matching observation
is not a correlated protocol acknowledgement. Failure or confirmation timeout
shows a small warning icon; tap for details and an explicit retry if the
target still differs, or dismiss to return to the reported value. No automatic
retry. The requested value is local UI state, not an optimistic HA state update.

Selecting a program still requires **Apply**. In the Boost view, choosing 30/60/90 minutes is local;
**Start Boost** sends the explicit request. Mode and cancel actions require a
click. Commands recheck read-only, availability, device mapping
and valid values at the gesture/dispatch boundary. State is never updated optimistically.

Temperature and humidity use Home Assistant's authenticated history API for the
last 24 hours. Both charts display a numeric vertical scale and intermediate
local-time labels. Hover with a mouse, or tap/drag with a finger, to inspect
the nearest recorded sample with a vertical cursor, value and time in the
existing chart heading. Touch selection remains visible until dismissed;
leaving the plot with the mouse, clicking outside, or Escape clears it.
The graph is also keyboard-accessible (arrow keys, Home and End).
Minima/maxima display their recorded times, are marked with small dots and
can be selected directly. Only recorded readings are selected, not interpolated
values; an initial carry-in state keeps its recorded timestamp, and explicitly
unknown/unavailable intervals remain gaps rather than zero values. The same
24-hour history request/cache is reused. No chart data are generated in production.

![Temperature history with a selected synthetic reading](images/screenshots/temperature-history-desktop.png)

![Humidity history with a selected synthetic reading](images/screenshots/humidity-history-desktop.png)

The statistics view requests seven days of climate history and sums intervals
whose recorded HVAC action is heating. Each interval is capped by the recorded
last-live timestamp and control age limit, so stale snapshots and missing
intervals are excluded. Days follow Home Assistant's configured timezone,
including midnight/DST boundaries. The view keeps today's recorded minutes,
and adds the total and daily average for the seven calendar dates (including
today, which is still in progress). The average divides recorded runtime by
the number of dates with usable data, not by seven when dates are missing;
a known zero counts as a day with data. Coverage is shown as days with data
out of seven, and a dashed line marks the average. Daily bar labels show
minutes below one hour and compact hours/minutes for longer durations (for
example, `45 min`, `1h35m`, `6h40m`). They remain clear of the average line.
The heading for today retains recorded minutes. The legend says **recorded runtime**: partial
history must not be read as complete physical runtime or energy consumption.
Before this integration has recorded those attributes, older days may have no
usable samples. No statistics sensors or recorder data are created or rewritten.

History is fetched when a history/statistics view is opened and cached for one
minute while the panel is open. If history/Recorder is unavailable or excludes
the entity, the card shows an honest unavailable/empty state; thermostat readings
and controls still work. History requires no new manual setup for the panel.

Read-only and unavailable states block command controls. Retained or stale
telemetry remains visible as a warning but does not block commands when a valid
device state has been observed and controls are enabled. Readings may be out of
date; a successful service request is not proof that the thermostat applied it.

## Optional personal dashboards

The automatic panel belongs to the integration and is not edited through
Lovelace's **Take control**. Existing personal dashboards remain untouched.

For an independently editable dashboard, the
[native-only example](../custom_components/bticino_smarther_mqtt/examples/dashboard.yaml)
remains available as an optional manual template. Replace its placeholder entity
IDs with your actual IDs. This route is not required for the automatic panel.

Disabling visibility or removing the final integration entry removes the panel,
without deleting user dashboards, entity history or Recorder data. Static assets
remain registered for the current HA process; Home Assistant has no public
static-route removal API. Module URLs include an asset hash so updated bundles
are fetched without a manual Resources entry.

## Italiano

Dopo la normale configurazione dell'integrazione compare automaticamente
**Smarther** nella barra laterale. Non occorre creare dashboard, registrare
risorse JavaScript o importare YAML.

Nelle Options di ciascun dispositivo, **Mostra questo termostato nel pannello
Smarther** è attivo per impostazione predefinita. Disattivandolo il dispositivo
scompare; nascondendo tutti i dispositivi scompare anche la voce nel menu.
Riattivandone uno, il pannello ricompare automaticamente. La visibilità non
abilita comandi e non modifica le dashboard personali.

Il pannello include temperatura, modalità, programma, Boost e telemetria. La grafica riprende il quadrante della card originale, con scorciatoie laterali,
grafici temperatura/umidità e statistiche dei minuti di riscaldamento registrati.
I grafici delle ultime 24 ore mostrano scala numerica e orari intermedi:
con mouse o tocco/trascinamento si esplorano le rilevazioni effettive,
visualizzando valore e orario nella testata e un cursore verticale.
Minima e massima hanno orario e punto selezionabile; i dati mancanti
restano distinti dai valori a zero.
Le statistiche mantengono il totale di oggi e mostrano totale e media giornaliera
delle ultime sette date locali, oggi compreso (in corso). La media considera
solo i giorni con dati utilizzabili, anche quelli con zero riscaldamento; i
giorni mancanti non valgono zero. Le etichette delle barre usano i minuti
sotto un'ora e ore/minuti in formato compatto per durate maggiori, ad esempio
`1h35m`; il totale di oggi resta in minuti. In Manuale i tasti + e − inviano l’ultimo valore
valido dopo due secondi dall’ultima pressione. Da Off o Auto, se il termostato
ha comunicato la protezione e un setpoint di riscaldamento insieme alla
modalità, gli stessi tasti passano a Manuale con un solo comando. Il passo
di Home Assistant è 0,1 °C. Scegli un valore superiore alla protezione del
tuo dispositivo. La modalità visualizzata segue la risposta del termostato.

Per riprendere l’ultima temperatura Manuale premi **Manuale**. Dopo il riavvio
serve un nuovo messaggio live che confermi quella temperatura in Manuale.
Se manca, scegli una temperatura. Se la protezione è ignota, i dati sono
incompleti o è attivo Boost, conferma con **Passa a Manuale**. Per un valore
digitato, Invio conferma in Manuale e l’uscita dal campo avvia l’attesa.
Nelle altre modalità conferma con **Passa a Manuale**.
Se arriva un nuovo setpoint live corrispondente, un singolo highlight discreto
segnala il riscontro. Durante l'attesa il valore richiesto resta visibile e
non si inviano comandi temperatura concorrenti; dopo 20 secondi senza conferma
o in caso di errore compare un'icona con dettagli e possibilità di riprovare
quando il valore differisce ancora. Nessun reinvio automatico.
Funziona allo stesso modo anche all’apertura diretta. Sola lettura e
indisponibilità impediscono i comandi; la telemetria obsoleta viene segnalata,
ma non blocca i comandi se è stato osservato uno stato valido.

## References

- [Custom panels](https://contributors.home-assistant.io/frontend/custom-ui/panel/)
- [Async static paths](https://contributors.home-assistant.io/blog/2024/06/18/async_register_static_paths/)
