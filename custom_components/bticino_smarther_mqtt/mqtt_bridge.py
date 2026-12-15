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
        self._manual_setpoint: float | None = None
        self.heating_protection_c: float | None = None
        self._automatic_program: int | None = None
        self.has_heating_target = False
        self.last_live_manual_target: datetime | None = None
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
        # Retained snapshots bootstrap a subscription. They have no sequence
        # number and cannot safely replace a newer live mode, target or program.
        if retained and self.last_live is not None:
            return

        self.state = self.state.merge(parsed)
        self.last_received = datetime.now(timezone.utc)
        self.last_retained = retained
        if not retained:
            self.last_live = self.last_received
            if parsed.setpoint_c is not None:
                self.last_live_setpoint_message = self.last_received

        self._observe_controls(parsed, retained)
        self._state_observed = True
        self._notify()

    def _observe_controls(self, report: ThermostatState, retained: bool) -> None:
        """Learn control values from individual reports, never merged fields."""
        target = report.setpoint_c
        if report.mode is None and report.function is None and target is None:
            return

        self.last_live_manual_target = None
        self.has_heating_target = (
            report.function == "HEATING" and report.mode is not None and target is not None
        )
        if report.function != "HEATING":
            return
        if report.mode == "AUTOMATIC" and report.program_number is not None:
            self._automatic_program = report.program_number
        if target is None:
            return
        if report.mode == "PROTECTION":
            self.heating_protection_c = target
            if self._manual_setpoint is not None and self._manual_setpoint <= target:
                self._manual_setpoint = None
        elif report.mode == "MANUAL" and not retained and 8 <= target <= 30:
            # A live Manual report supersedes an older, conflicting floor.
            # Neither a schedule nor a sent command establishes this.
            if self.heating_protection_c is not None and target <= self.heating_protection_c:
                self.heating_protection_c = None
            self._manual_setpoint = target
            self.last_live_manual_target = self.last_received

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
        # Protection may report its own program number (including zero).
        program = self._automatic_program
        if program is None:
            program = self.state.program_number
        if mode == "auto" and program is None:
            raise HomeAssistantError(
                "Cannot enable automatic mode: thermostat program is unknown. "
                "Select a program first."
            )
        if mode == "heat" and self._manual_setpoint is None:
            raise HomeAssistantError(
                "No usable temperature has been reported outside protection mode. "
                "Set a temperature before switching to Heat."
            )
        await self._async_publish_command(
            command_mode, mode, self._manual_setpoint, program,
        )

    async def async_set_temperature(self, temperature: float) -> None:
        # On V1 a Manual SET at the heating floor can activate Protection.
        # Apply the same guard to the native climate card as to the panel.
        if self.heating_protection_c is not None and temperature <= self.heating_protection_c:
            self._require_command_permission()
            raise HomeAssistantError(
                f"Choose a Manual temperature above the reported heating protection "
                f"temperature ({self.heating_protection_c:g} °C)."
            )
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
