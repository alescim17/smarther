"""MQTT adapter: exact-topic subscriptions, no own socket or broker control."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timezone
from hashlib import sha256
import logging

from homeassistant.components import mqtt
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from .const import CONF_ENABLE_CONTROLS, CONF_TOPIC_PREFIX
from .protocol import (
    ProtocolError,
    ThermostatState,
    command_boost,
    command_mode,
    command_program,
    command_temperature,
    parse_program_profile,
    parse_state,
)

_LOGGER = logging.getLogger(__name__)

_COMMAND_ERRORS = {
    "invalid_setpoint": "Set a temperature between 8 and 30 °C.",
    "setpoint_required": "Set a temperature before switching to Heat.",
    "invalid_program": "Select a valid thermostat program.",
    "invalid_boost": "Select a Boost duration of 30, 60 or 90 minutes.",
    "unsupported_hvac_mode": "Unsupported Smarther HVAC mode.",
}


class SmartherMqttHub:
    """One config entry owns exactly one thermostat and its MQTT callbacks."""

    def __init__(self, hass: HomeAssistant, entry) -> None:
        self.hass = hass
        self.entry = entry
        self.prefix = entry.data[CONF_TOPIC_PREFIX]
        self.stable_id = sha256(self.prefix.encode("utf-8")).hexdigest()[:24]
        self.state = ThermostatState()
        self._last_non_protection_setpoint: float | None = None
        self._heating_protection_setpoint: float | None = None
        self._heating_protection_is_live = False
        self.programs: dict[int, str] = {}
        self.last_received: datetime | None = None
        self.last_live: datetime | None = None
        self.last_live_setpoint_message: datetime | None = None
        self.last_retained: bool | None = None
        self._state_observed = False
        self._unsubscribe: list[Callable[[], None]] = []
        self._listeners: set[Callable[[], None]] = set()
        self._closed = False

    @property
    def device_info(self) -> dict:
        return {
            "identifiers": {("bticino_smarther_mqtt", self.stable_id)},
            "name": self.entry.title,
            "manufacturer": "BTicino",
            "model": "Smarther V1 (MQTT)",
        }

    @property
    def read_only(self) -> bool:
        return not bool(self.entry.options.get(CONF_ENABLE_CONTROLS, False))

    @property
    def has_state(self) -> bool:
        return self._state_observed

    @callback
    def listen(self, listener: Callable[[], None]) -> Callable[[], None]:
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)

    @callback
    def _notify(self) -> None:
        for listener in tuple(self._listeners):
            listener()

    @callback
    def _on_state(self, message) -> None:
        if self._closed:
            return
        try:
            parsed = parse_state(message.payload)
        except ProtocolError as exc:
            # Do not log payloads or private MQTT topic/identifiers.
            _LOGGER.debug("Discarded invalid Smarther message: %s", exc)
            return
        retained = bool(getattr(message, "retain", False))
        self.state = self.state.merge(parsed)
        # A configurable heating protection target can also appear in Auto.
        # Learn it only from an explicit Protection mode/target pair with a
        # known heating function. Never promote a stale merged target, or let
        # an old retained report replace a threshold already observed live.
        if (
            parsed.mode == "PROTECTION"
            and parsed.setpoint_c is not None
            and self.state.function == "HEATING"
            and (not retained or not self._heating_protection_is_live)
        ):
            self._heating_protection_setpoint = parsed.setpoint_c
            self._heating_protection_is_live = not retained
            if (
                self._last_non_protection_setpoint is not None
                and self._last_non_protection_setpoint <= parsed.setpoint_c
            ):
                self._last_non_protection_setpoint = None
        # Only an explicitly reported, usable target in a known active mode
        # can become the Heat resume target. Never promote a merged old value
        # after a mode-only update, a cooling target or a known protection value.
        if (
            parsed.setpoint_c is not None
            and self.state.mode in ("MANUAL", "AUTOMATIC", "BOOST")
            and self.state.function != "COOLING"
            and 8 <= parsed.setpoint_c <= 30
            and (
                self._heating_protection_setpoint is None
                or parsed.setpoint_c > self._heating_protection_setpoint
            )
        ):
            self._last_non_protection_setpoint = parsed.setpoint_c
        self.last_received = datetime.now(timezone.utc)
        self.last_retained = retained
        if not self.last_retained:
            self.last_live = self.last_received
        # A partial ambient/humidity update must not make an old, merged
        # setpoint look newly confirmed. A retained setpoint replaces the
        # merged value but cannot establish a live observation.
        if parsed.setpoint_c is not None:
            self.last_live_setpoint_message = (
                None if self.last_retained else self.last_received
            )
        self._state_observed = True
        self._notify()

    @callback
    def _on_program(self, number: int, message) -> None:
        if self._closed:
            return
        try:
            name = parse_program_profile(message.payload)
        except ProtocolError:
            return
        if name:
            self.programs[number] = name
        else:
            self.programs.pop(number, None)
        self._notify()

    async def async_start(self) -> None:
        """Subscribe to exact topics. No MQTT command is sent by setup."""
        topics = [
            (f"{self.prefix}/device_state", self._on_state),
        ]
        for idx in range(1, 4):
            @callback
            def on_program(message, number=idx):
                """Keep entity updates on Home Assistant's event loop."""
                self._on_program(number, message)

            topics.append((f"{self.prefix}/device_profile/{idx:02d}", on_program))
        try:
            for topic, callback_fn in topics:
                self._unsubscribe.append(
                    await mqtt.async_subscribe(self.hass, topic, callback_fn, 0)
                )
        except Exception:
            self.close()
            raise

    @callback
    def close(self) -> None:
        self._closed = True
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe.clear()
        self._listeners.clear()

    def _require_command_permission(self) -> None:
        if self.read_only:
            raise HomeAssistantError(
                "Smarther control commands are disabled. Enable them in integration options "
                "only after verifying the MQTT bridge and disabling competing legacy control."
            )
        if not self.has_state:
            raise HomeAssistantError("No thermostat state has been observed")

    async def _publish(self, payload: str) -> None:
        self._require_command_permission()
        # Never publish retained actuator commands, even if legacy YAML did so.
        await mqtt.async_publish(self.hass, f"{self.prefix}/device_state/set", payload, 0, False)

    async def _async_publish_command(
        self, command: Callable[..., str], *args: object
    ) -> None:
        """Report protocol validation failures as actionable HA service errors."""
        self._require_command_permission()
        try:
            payload = command(*args)
        except ProtocolError as exc:
            raise HomeAssistantError(
                _COMMAND_ERRORS.get(str(exc), "The thermostat command is invalid.")
            ) from exc
        await self._publish(payload)

    async def async_set_mode(self, mode: str) -> None:
        if mode == "auto" and self.state.program_number is None:
            raise HomeAssistantError(
                "Cannot enable automatic mode: thermostat program is unknown. "
                "Select a program first."
            )
        if mode == "heat" and self._last_non_protection_setpoint is None:
            raise HomeAssistantError(
                "No usable temperature has been reported outside protection mode. "
                "Set a temperature before switching to Heat."
            )
        await self._async_publish_command(
            command_mode, mode, self._last_non_protection_setpoint,
            self.state.program_number,
        )

    async def async_set_temperature(self, temperature: float) -> None:
        await self._async_publish_command(command_temperature, temperature)

    async def async_select_program(self, program: int) -> None:
        if program and program not in self.programs:
            raise HomeAssistantError("The selected program has not been observed")
        await self._async_publish_command(command_program, program)

    async def async_boost(self, duration: int) -> None:
        now = dt_util.now()
        await self._async_publish_command(command_boost, duration, now)

    async def async_cancel_boost(self) -> None:
        """Resume the previous schedule, not an arbitrary manual setpoint.

        The legacy installation's boost-cancel flow resumes AUTO. Require an
        observed program number before doing that; do not guess or create an
        optimistic command if the device didn't report its program.
        """
        if self.state.mode != "BOOST":
            raise HomeAssistantError("Thermostat is not reporting BOOST mode")
        if self.state.program_number is None:
            raise HomeAssistantError("Cannot resume automatic mode: device program is unknown")
        await self._async_publish_command(command_program, self.state.program_number)
