"""Exercise real command/state paths with synthetic Home Assistant and MQTT."""

from datetime import datetime, timedelta, timezone
from enum import Enum
import importlib.util
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from xml.etree import ElementTree as ET

COMPONENT = Path(__file__).resolve().parents[1] / "custom_components/bticino_smarther_mqtt"


class HomeAssistantError(Exception):
    pass


class Entity:
    pass


class ClimateEntity(Entity):
    @property
    def hvac_modes(self):
        return self._attr_hvac_modes


class SensorEntity(Entity):
    pass


class HVACMode(str, Enum):
    OFF = "off"
    HEAT = "heat"
    AUTO = "auto"


def _module(name, **attributes):
    module = ModuleType(name)
    module.__dict__.update(attributes)
    return module


def _load_components():
    """Import production modules, replacing only the external HA boundary.

    The private package avoids running integration setup. All import stubs are
    removed afterward, so other test modules cannot inherit a fake HA install.
    """
    package_name = "_smarther_command_tests"
    stubs = {
        name: _module(name, __path__=[])
        for name in (
            "homeassistant", "homeassistant.components", "homeassistant.helpers",
            "homeassistant.util", package_name,
        )
    }
    stubs.update({
        "homeassistant.core": _module(
            "homeassistant.core", HomeAssistant=object, callback=lambda fn: fn,
        ),
        "homeassistant.exceptions": _module(
            "homeassistant.exceptions", HomeAssistantError=HomeAssistantError,
        ),
        "homeassistant.helpers.entity": _module(
            "homeassistant.helpers.entity", Entity=Entity,
        ),
        "homeassistant.components.mqtt": _module(
            "homeassistant.components.mqtt", async_publish=AsyncMock(),
        ),
        "homeassistant.util.dt": _module(
            "homeassistant.util.dt", now=lambda: datetime.now(timezone.utc),
            get_default_time_zone=lambda: timezone.utc,
        ),
        "homeassistant.components.sensor": _module(
            "homeassistant.components.sensor", SensorEntity=SensorEntity,
            SensorDeviceClass=SimpleNamespace(HUMIDITY="humidity", TIMESTAMP="timestamp"),
            SensorStateClass=SimpleNamespace(MEASUREMENT="measurement"),
        ),
        "homeassistant.components.climate": _module(
            "homeassistant.components.climate", ClimateEntity=ClimateEntity,
            ATTR_HVAC_MODE="hvac_mode", HVACMode=HVACMode,
            ClimateEntityFeature=SimpleNamespace(TARGET_TEMPERATURE=1, TURN_OFF=2, TURN_ON=4),
            HVACAction=SimpleNamespace(OFF="off", HEATING="heating", IDLE="idle"),
        ),
        "homeassistant.const": _module(
            "homeassistant.const", ATTR_TEMPERATURE="temperature", PERCENTAGE="%",
            EntityCategory=SimpleNamespace(DIAGNOSTIC="diagnostic"),
            UnitOfTemperature=SimpleNamespace(CELSIUS="°C"),
        ),
    })
    loaded = {}
    with patch.dict(sys.modules, stubs):
        for name in ("const", "protocol", "entity", "mqtt_bridge", "sensor", "climate"):
            spec = importlib.util.spec_from_file_location(
                f"{package_name}.{name}", COMPONENT / f"{name}.py"
            )
            module = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = module
            spec.loader.exec_module(module)
            loaded[name] = module
    return SimpleNamespace(**loaded)


components = _load_components()
protocol = components.protocol
bridge = components.mqtt_bridge


def make_hub(controls=True):
    return bridge.SmartherMqttHub(
        SimpleNamespace(),
        SimpleNamespace(
            title="Synthetic thermostat", data={"topic_prefix": "/smarther/test"},
            options={"enable_controls": controls},
        ),
    )


def observe(hub, attributes, retain=False):
    hub._on_state(SimpleNamespace(
        payload=f"<OWNMsg><Params {attributes}/></OWNMsg>", retain=retain,
    ))


def payload_params(payload):
    params = {}
    for node in ET.fromstring(payload).iter("Params"):
        params.update(node.attrib)
    return params


class CommandTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.publish = AsyncMock()
        publish_patch = patch.object(bridge.mqtt, "async_publish", self.publish)
        publish_patch.start()
        self.addCleanup(publish_patch.stop)

    def published_params(self, hub):
        self.publish.assert_awaited_once()
        hass, topic, payload, qos, retain = self.publish.await_args.args
        self.assertIs(hass, hub.hass)
        self.assertEqual(topic, "/smarther/test/device_state/set")
        self.assertEqual(qos, 0)
        self.assertIs(retain, False)
        return payload_params(payload)

    async def test_retained_state_allows_explicit_nonretained_command(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="20"', retain=True)
        self.assertIsNone(hub.last_live)
        await hub.async_set_temperature(21)
        self.assertEqual(self.published_params(hub)["setpoint"], "21.00000")

    async def test_read_only_and_missing_state_block_commands(self):
        for controls, has_state in ((False, True), (True, False), (False, False)):
            hub = make_hub(controls)
            if has_state:
                observe(hub, 'mode="BOOST" setpoint="20" program_number="0"')
            for name, args in (
                ("async_set_mode", ("off",)), ("async_set_temperature", (21,)),
                ("async_select_program", (0,)), ("async_boost", (30,)),
                ("async_cancel_boost", ()),
            ):
                with self.subTest(controls=controls, has_state=has_state, command=name):
                    with self.assertRaises(HomeAssistantError):
                        await getattr(hub, name)(*args)
                    self.publish.assert_not_awaited()

    async def test_auto_unknown_program_does_not_choose_default(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="20"')
        with self.assertRaisesRegex(HomeAssistantError, "program.*unknown"):
            await hub.async_set_mode("auto")
        self.publish.assert_not_awaited()

    async def test_auto_preserves_each_reported_program_including_zero(self):
        for program in range(4):
            with self.subTest(program=program):
                self.publish.reset_mock()
                hub = make_hub()
                observe(hub, f'mode="MANUAL" program_number="{program}"')
                await hub.async_set_mode("auto")
                params = self.published_params(hub)
                self.assertEqual(params["mode"], "AUTOMATIC")
                self.assertEqual(params["program_number"], str(program))

    async def test_off_then_heat_or_turn_on_restores_last_reported_target(self):
        for use_turn_on in (False, True):
            with self.subTest(turn_on=use_turn_on):
                self.publish.reset_mock()
                hub = make_hub()
                observe(hub, 'function="HEATING" mode="MANUAL" setpoint="21.5"')
                await hub.async_set_mode("off")
                off = self.published_params(hub)
                self.assertEqual(off["mode"], "PROTECTION")
                self.assertEqual(off["setpoint"], "7.00000")
                observe(hub, 'mode="PROTECTION" setpoint="7"')
                self.assertEqual(hub.state.setpoint_c, 7)
                self.publish.reset_mock()
                if use_turn_on:
                    await components.climate.SmartherThermostat(hub).async_turn_on()
                else:
                    await hub.async_set_mode("heat")
                heat = self.published_params(hub)
                self.assertEqual(heat["mode"], "MANUAL")
                self.assertEqual(heat["setpoint"], "21.50000")

    async def test_heat_without_usable_report_asks_user_to_set_temperature(self):
        for attributes in (
            'mode="PROTECTION" setpoint="7"',
            'mode="MANUAL" ambient_temperature_value="19"',
            'setpoint="20"',
        ):
            for use_turn_on in (False, True):
                with self.subTest(state=attributes, turn_on=use_turn_on):
                    hub = make_hub()
                    observe(hub, attributes, retain=True)
                    with self.assertRaisesRegex(HomeAssistantError, "[Ss]et a temperature"):
                        if use_turn_on:
                            await components.climate.SmartherThermostat(hub).async_turn_on()
                        else:
                            await hub.async_set_mode("heat")
                    self.publish.assert_not_awaited()

    async def test_partial_updates_never_promote_a_merged_target(self):
        for reports in (
            ('function="HEATING" mode="MANUAL"', 'setpoint="13"'),
            ('function="HEATING" setpoint="13"', 'mode="MANUAL"'),
            ('function="HEATING"', 'mode="MANUAL" setpoint="13"'),
            ('mode="MANUAL" setpoint="13"', 'function="HEATING"'),
        ):
            for previous in (None, 20):
                with self.subTest(reports=reports, previous=previous):
                    self.publish.reset_mock()
                    hub = make_hub()
                    if previous:
                        observe(hub, f'function="HEATING" mode="MANUAL" setpoint="{previous}"')
                    observe(hub, 'function="HEATING" mode="PROTECTION" setpoint="13"')
                    for attributes in reports:
                        observe(hub, attributes)
                    self.assertIsNone(hub.last_live_manual_target)
                    if previous is None:
                        with self.assertRaises(HomeAssistantError):
                            await hub.async_set_mode("heat")
                        self.publish.assert_not_awaited()
                    else:
                        await hub.async_set_mode("heat")
                        self.assertEqual(self.published_params(hub)["setpoint"], "20.00000")

    async def test_manual_survives_schedule_and_boost_without_known_protection(self):
        for mode, target in (("MANUAL", 8), ("AUTOMATIC", 13), ("BOOST", 30)):
            with self.subTest(mode=mode, target=target):
                self.publish.reset_mock()
                hub = make_hub()
                observe(hub, 'function="HEATING" mode="MANUAL" setpoint="17"')
                observe(hub, f'function="HEATING" mode="{mode}" setpoint="{target}"')
                await hub.async_set_mode("heat")
                expected = target if mode == "MANUAL" else 17
                self.assertEqual(self.published_params(hub)["setpoint"], f"{expected:.5f}")

    async def test_unusable_reports_do_not_replace_a_valid_target(self):
        for target in ("7", "7.9", "30.1", "45", "nan", "inf", "invalid"):
            with self.subTest(target=target):
                self.publish.reset_mock()
                hub = make_hub()
                observe(hub, 'function="HEATING" mode="MANUAL" setpoint="20"')
                observe(hub, f'function="HEATING" mode="MANUAL" setpoint="{target}"')
                observe(hub, 'mode="PROTECTION" setpoint="7"')
                await hub.async_set_mode("heat")
                self.assertEqual(self.published_params(hub)["setpoint"], "20.00000")

    async def test_heat_keeps_target_when_auto_reports_heating_protection(self):
        for retained in (False, True):
            for return_to_protection in (False, True):
                with self.subTest(retained=retained, protection=return_to_protection):
                    self.publish.reset_mock()
                    hub = make_hub()
                    observe(
                        hub, 'function="HEATING" mode="PROTECTION" setpoint="13"',
                        retain=retained,
                    )
                    # Anonymized observed sequence, conditional on known HEATING.
                    for mode, target in (
                        ("PROTECTION", 13), ("MANUAL", 13.4),
                        ("PROTECTION", 13), ("MANUAL", 13.4), ("MANUAL", 17),
                        ("PROTECTION", 13), ("MANUAL", 17), ("AUTOMATIC", 13),
                    ):
                        observe(hub, f'function="HEATING" mode="{mode}" setpoint="{target}"')
                    if return_to_protection:
                        observe(hub, 'mode="PROTECTION" setpoint="13"')
                    await components.climate.SmartherThermostat(hub).async_set_hvac_mode(
                        HVACMode.HEAT
                    )
                    params = self.published_params(hub)
                    self.assertEqual(params["mode"], "MANUAL")
                    self.assertEqual(params["setpoint"], "17.00000")

    async def test_restart_requires_manual_evidence_or_explicit_choice(self):
        for mode in ("PROTECTION", "AUTOMATIC", "BOOST", "MANUAL"):
            for retained in (True, False):
                if not retained and mode == "MANUAL":
                    continue
                with self.subTest(mode=mode, retained=retained):
                    self.publish.reset_mock()
                    hub = make_hub()
                    climate = components.climate.SmartherThermostat(hub)
                    observe(hub, f'function="HEATING" mode="{mode}" setpoint="13" '
                            'program_number="0"', retain=retained)
                    observe(hub, 'ambient_temperature_value="20"')
                    with self.assertRaisesRegex(HomeAssistantError, "Set a temperature"):
                        await climate.async_turn_on()
                    self.publish.assert_not_awaited()
                    await climate.async_set_temperature(temperature=13.4)
                    params = self.published_params(hub)
                    self.assertEqual((params["mode"], params["setpoint"]), ("MANUAL", "13.40000"))
                    self.assertEqual(hub.state.mode, mode)
                    self.assertIsNone(climate.extra_state_attributes["last_live_manual_target"])
                    observe(hub, 'function="HEATING" mode="MANUAL" setpoint="13.4"')
                    self.assertEqual(climate.hvac_mode, HVACMode.HEAT)
                    self.assertIsNotNone(climate.extra_state_attributes["last_live_manual_target"])

    async def test_confirmed_manual_at_minimum_is_not_classified_by_temperature(self):
        for minimum in (8, 13, 15.5):
            with self.subTest(minimum=minimum):
                self.publish.reset_mock()
                hub = make_hub()
                observe(hub, f'function="HEATING" mode="PROTECTION" setpoint="{minimum}"')
                climate = components.climate.SmartherThermostat(hub)
                for target in (minimum, minimum - 0.1):
                    with self.assertRaisesRegex(HomeAssistantError, "above.*protection"):
                        await climate.async_set_temperature(temperature=target)
                self.publish.assert_not_awaited()
                with self.assertRaises(HomeAssistantError):
                    await hub.async_set_mode("heat")
                observe(hub, f'function="HEATING" mode="MANUAL" setpoint="{minimum}"')
                self.assertIsNone(hub.heating_protection_c)
                observe(hub, 'function="HEATING" mode="AUTOMATIC" setpoint="19"')
                await hub.async_set_mode("heat")
                self.assertEqual(self.published_params(hub)["setpoint"], f"{minimum:.5f}")

    async def test_late_protection_preserves_manual_unless_floor_has_risen(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="17"')
        observe(hub, 'function="HEATING" mode="AUTOMATIC" setpoint="13"')
        observe(hub, 'function="HEATING" mode="PROTECTION" setpoint="13"')
        await hub.async_set_mode("heat")
        self.assertEqual(self.published_params(hub)["setpoint"], "17.00000")
        self.publish.reset_mock()
        observe(hub, 'function="HEATING" mode="PROTECTION" setpoint="18"')
        with self.assertRaises(HomeAssistantError):
            await hub.async_set_mode("heat")
        self.publish.assert_not_awaited()

    async def test_partial_or_cooling_reports_do_not_establish_heating_protection(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="17"')
        for attributes in (
            'mode="PROTECTION"', 'setpoint="24"', 'mode="PROTECTION" setpoint="24"',
            'function="HEATING"', 'function="COOLING" mode="PROTECTION" setpoint="35"',
            'function="COOLING" mode="MANUAL" setpoint="21"',
        ):
            observe(hub, attributes)
            self.assertIsNone(hub.heating_protection_c)
        await hub.async_set_mode("heat")
        self.assertEqual(self.published_params(hub)["setpoint"], "17.00000")

    async def test_late_retained_report_does_not_replace_live_choices(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="PROTECTION" setpoint="7"', retain=True)
        self.assertEqual(hub.heating_protection_c, 7)
        observe(hub, 'function="HEATING" mode="PROTECTION" setpoint="13"')
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="17" program_number="1"')
        for mode in ("MANUAL", "PROTECTION", "AUTOMATIC"):
            observe(hub, f'function="HEATING" mode="{mode}" setpoint="19" '
                    'program_number="2"', retain=True)
        self.assertEqual(hub.heating_protection_c, 13)
        self.assertEqual(hub.state.mode, "MANUAL")
        self.assertEqual(hub.state.program_number, 1)
        await hub.async_set_mode("heat")
        self.assertEqual(self.published_params(hub)["setpoint"], "17.00000")

    async def test_replay_heating_responses_through_native_climate(self):
        hub = make_hub()
        climate = components.climate.SmartherThermostat(hub)
        for mode, target, expected in (
            ("PROTECTION", 13, HVACMode.OFF),
            ("MANUAL", 13.4, HVACMode.HEAT),
            ("AUTOMATIC", 13, HVACMode.AUTO),
        ):
            observe(hub, f'function="HEATING" mode="{mode}" setpoint="{target}" '
                    'program_number="0"')
            self.assertEqual(climate.hvac_mode, expected)
            self.assertEqual(climate.native_target_temperature, target)
            self.assertTrue(climate.extra_state_attributes["has_heating_target"])
        with self.assertRaisesRegex(HomeAssistantError, "above.*protection"):
            await climate.async_set_temperature(temperature=13)
        self.publish.assert_not_awaited()
        await climate.async_set_hvac_mode(HVACMode.HEAT)
        params = self.published_params(hub)
        self.assertEqual(params["function"], "HEATING")
        self.assertEqual(params["mode"], "MANUAL")
        self.assertEqual(params["setpoint"], "13.40000")
        self.assertNotIn("program_number", params)
        self.assertEqual(climate.hvac_mode, HVACMode.AUTO)
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="13.4" program_number="0"')
        self.assertEqual(climate.hvac_mode, HVACMode.HEAT)
        observe(hub, 'ambient_temperature_value="20"')
        self.assertTrue(hub.has_heating_target)
        observe(hub, 'mode="AUTOMATIC"')
        self.assertFalse(hub.has_heating_target)
        self.assertIsNone(hub.last_live_manual_target)

    async def test_thirteen_can_be_a_normal_target_elsewhere(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="PROTECTION" setpoint="7"')
        await hub.async_set_temperature(13)
        self.assertEqual(self.published_params(hub)["setpoint"], "13.00000")

    async def test_auto_off_auto_preserves_schedule_even_if_off_reports_zero(self):
        for program in range(4):
            with self.subTest(program=program):
                self.publish.reset_mock()
                hub = make_hub()
                observe(hub, f'function="HEATING" mode="AUTOMATIC" setpoint="13" '
                        f'program_number="{program}"')
                await hub.async_set_mode("off")
                self.assertEqual(self.published_params(hub)["mode"], "PROTECTION")
                self.publish.reset_mock()
                observe(hub, 'function="HEATING" mode="PROTECTION" setpoint="13" '
                        'program_number="0"')
                await hub.async_set_mode("auto")
                params = self.published_params(hub)
                self.assertEqual((params["mode"], params["program_number"]),
                                 ("AUTOMATIC", str(program)))
                self.assertNotIn("setpoint", params)

    async def test_outgoing_temperature_is_not_remembered_before_device_report(self):
        for previous in (None, 20):
            with self.subTest(previous=previous):
                self.publish.reset_mock()
                hub = make_hub()
                if previous is not None:
                    observe(hub, f'function="HEATING" mode="MANUAL" setpoint="{previous}"')
                observe(hub, 'mode="PROTECTION" setpoint="7"')
                await hub.async_set_temperature(22)
                self.assertEqual(self.published_params(hub)["setpoint"], "22.00000")
                self.assertEqual(hub.state.setpoint_c, 7)
                self.publish.reset_mock()
                if previous is None:
                    with self.assertRaises(HomeAssistantError):
                        await hub.async_set_mode("heat")
                    self.publish.assert_not_awaited()
                else:
                    await hub.async_set_mode("heat")
                    self.assertEqual(self.published_params(hub)["setpoint"], "20.00000")
                self.publish.reset_mock()
                observe(hub, 'function="HEATING" mode="MANUAL" setpoint="22"')
                observe(hub, 'mode="PROTECTION" setpoint="7"')
                await hub.async_set_mode("heat")
                self.assertEqual(self.published_params(hub)["setpoint"], "22.00000")

    async def test_invalid_commands_are_actionable_errors_without_publish(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="20"')
        for name, args in (
            ("async_set_mode", ("cool",)), ("async_boost", (15,)),
            ("async_set_temperature", (7,)), ("async_set_temperature", (31,)),
            ("async_set_temperature", (float("nan"),)),
            ("async_set_temperature", (float("inf"),)),
        ):
            with self.subTest(command=name, arguments=args):
                with self.assertRaises(HomeAssistantError) as raised:
                    await getattr(hub, name)(*args)
                self.assertIsInstance(raised.exception.__cause__, protocol.ProtocolError)
                self.publish.assert_not_awaited()

    async def test_every_command_path_translates_protocol_errors(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="20"')
        observe(hub, 'mode="BOOST" setpoint="20" program_number="0"')
        for name, args, builder in (
            ("async_set_mode", ("heat",), "command_mode"),
            ("async_set_temperature", (21,), "command_temperature"),
            ("async_select_program", (0,), "command_program"),
            ("async_boost", (30,), "command_boost"),
            ("async_cancel_boost", (), "command_program"),
        ):
            with self.subTest(command=name):
                with patch.object(bridge, builder, side_effect=protocol.ProtocolError("invalid_command")):
                    with self.assertRaises(HomeAssistantError) as raised:
                        await getattr(hub, name)(*args)
                self.assertIsInstance(raised.exception.__cause__, protocol.ProtocolError)
                self.publish.assert_not_awaited()

    async def test_cancel_boost_requires_known_program_and_preserves_it(self):
        hub = make_hub()
        observe(hub, 'mode="BOOST"')
        with self.assertRaises(HomeAssistantError):
            await hub.async_cancel_boost()
        self.publish.assert_not_awaited()
        observe(hub, 'program_number="2"')
        await hub.async_cancel_boost()
        params = self.published_params(hub)
        self.assertEqual(params["mode"], "AUTOMATIC")
        self.assertEqual(params["program_number"], "2")

    async def test_boost_uses_ha_local_clock_for_all_supported_durations(self):
        hub = make_hub()
        observe(hub, 'function="HEATING" mode="MANUAL" setpoint="20"')
        for month, offset in ((1, 1), (7, 2)):
            now = datetime(2026, month, 15, 12, 30, tzinfo=timezone(timedelta(hours=offset)))
            for duration in (30, 60, 90):
                with self.subTest(month=month, offset=offset, duration=duration):
                    self.publish.reset_mock()
                    with patch.object(bridge.dt_util, "now", return_value=now) as clock:
                        await hub.async_boost(duration)
                    clock.assert_called_once_with()
                    params = self.published_params(hub)
                    self.assertEqual(params["mode"], "BOOST")
                    self.assertEqual(params["init_date_and_time_validity"], now.strftime("%Y-%m-%dT%H:%M:%S"))
                    self.assertEqual(params["end_date_and_time_validity"], (now + timedelta(minutes=duration)).strftime("%Y-%m-%dT%H:%M:%S"))


class StateAndSensorTests(unittest.TestCase):
    def test_only_explicit_live_setpoint_refreshes_confirmation_marker(self):
        hub = make_hub()
        observe(hub, 'setpoint="20.0" mode="MANUAL"', retain=True)
        self.assertIsNone(hub.last_live_setpoint_message)
        observe(hub, 'setpoint="21.0"')
        stamp = hub.last_live_setpoint_message
        self.assertIsNotNone(stamp)
        self.assertEqual(stamp, hub.last_received)
        observe(hub, 'ambient_temperature_value="19.0"')
        self.assertEqual(hub.state.setpoint_c, 21.0)
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        observe(hub, 'setpoint="invalid" ambient_temperature_value="19.1"')
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        observe(hub, 'ambient_temperature_value="19.2"', retain=True)
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        observe(hub, 'setpoint="22.0"', retain=True)
        self.assertEqual(hub.state.setpoint_c, 21.0)
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        observe(hub, 'ambient_temperature_value="19.3"')
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        observe(hub, 'setpoint="22.0"')
        self.assertEqual(hub.state.setpoint_c, 22.0)
        self.assertEqual(hub.last_live_setpoint_message, hub.last_received)
        self.assertIsNotNone(hub.last_live_setpoint_message)

    def test_naive_boost_end_uses_cached_ha_timezone(self):
        for month, offset in ((1, 1), (7, 2)):
            with self.subTest(month=month, offset=offset):
                hub = make_hub()
                end = f"2026-{month:02d}-15T13:00:00"
                observe(hub, f'mode="BOOST" end_date_and_time_validity="{end}"')
                sensor = components.sensor.SmartherSensor(hub, "boost_end", "Boost end")
                zone = timezone(timedelta(hours=offset))
                with patch.object(components.sensor.dt_util, "get_default_time_zone", return_value=zone) as get_zone:
                    result = sensor.native_value
                self.assertEqual(result, datetime.fromisoformat(end).replace(tzinfo=zone))
                self.assertIs(result.tzinfo, zone)
                get_zone.assert_called_once_with()

    def test_aware_boost_end_keeps_reported_timezone(self):
        hub = make_hub()
        end = "2026-07-15T13:00:00+03:00"
        observe(hub, f'mode="BOOST" end_date_and_time_validity="{end}"')
        sensor = components.sensor.SmartherSensor(hub, "boost_end", "Boost end")
        with patch.object(components.sensor.dt_util, "get_default_time_zone") as get_zone:
            self.assertEqual(sensor.native_value, datetime.fromisoformat(end))
        get_zone.assert_not_called()

    def test_missing_invalid_or_inactive_boost_end_is_unavailable(self):
        hub = make_hub()
        sensor = components.sensor.SmartherSensor(hub, "boost_end", "Boost end")
        for mode, end in (
            (None, None), ("BOOST", None), ("BOOST", "invalid"),
            ("MANUAL", "2026-01-15T13:00:00"),
        ):
            with self.subTest(mode=mode, end=end):
                hub.state = protocol.ThermostatState(mode=mode, boost_end=end)
                with patch.object(components.sensor.dt_util, "get_default_time_zone") as get_zone:
                    self.assertIsNone(sensor.native_value)
                get_zone.assert_not_called()

    def test_protocol_auto_requires_explicit_program(self):
        with self.assertRaises(protocol.ProtocolError):
            protocol.command_mode("auto")
        self.assertEqual(
            payload_params(protocol.command_mode("auto", program=0))["program_number"], "0"
        )


if __name__ == "__main__":
    unittest.main()
