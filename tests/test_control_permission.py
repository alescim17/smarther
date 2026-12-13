"""Exercise the backend command gate without connecting to an MQTT broker."""

import ast
from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock
from xml.etree import ElementTree as ET

SOURCE = Path(__file__).resolve().parents[1] / "custom_components/bticino_smarther_mqtt/mqtt_bridge.py"
tree = ast.parse(SOURCE.read_text())
method = next(
    method for cls in tree.body if isinstance(cls, ast.ClassDef)
    for method in cls.body if isinstance(method, ast.FunctionDef)
    and method.name == "_require_command_permission"
)


class HomeAssistantError(Exception):
    pass


namespace = {"HomeAssistantError": HomeAssistantError}
exec(compile(ast.fix_missing_locations(ast.Module(body=[method], type_ignores=[])), str(SOURCE), "exec"), namespace)
require_permission = namespace["_require_command_permission"]

# Load the actual pure protocol parser, then execute only the MQTT state
# callback against a synthetic hub. No Home Assistant or broker required.
spec = importlib.util.spec_from_file_location("smarther_protocol_test", SOURCE.with_name("protocol.py"))
protocol = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = protocol
spec.loader.exec_module(protocol)
state_method = next(
    method for cls in tree.body if isinstance(cls, ast.ClassDef)
    for method in cls.body if isinstance(method, ast.FunctionDef)
    and method.name == "_on_state"
)
state_namespace = {
    "callback": lambda fn: fn, "parse_state": protocol.parse_state,
    "ProtocolError": protocol.ProtocolError, "datetime": datetime, "timezone": timezone,
    "_LOGGER": SimpleNamespace(debug=lambda *args: None),
}
exec(compile(ast.fix_missing_locations(ast.Module(body=[state_method], type_ignores=[])), str(SOURCE), "exec"), state_namespace)
on_state = state_namespace["_on_state"]


class ControlPermissionTests(unittest.TestCase):
    def test_retained_state_with_controls_enabled(self):
        require_permission(SimpleNamespace(read_only=False, has_state=True, last_live=None))

    def test_read_only_and_missing_state_are_rejected(self):
        for read_only, has_state in [(True, True), (False, False), (True, False)]:
            with self.subTest(read_only=read_only, has_state=has_state):
                with self.assertRaises(HomeAssistantError):
                    require_permission(SimpleNamespace(read_only=read_only, has_state=has_state, last_live=None))


class SetpointObservationTests(unittest.TestCase):
    def test_only_explicit_live_setpoint_refreshes_confirmation_marker(self):
        hub = SimpleNamespace(
            _closed=False, state=protocol.ThermostatState(),
            last_received=None, last_live=None, last_retained=None,
            last_live_setpoint_message=None, _state_observed=False,
            _notify=lambda: None,
        )

        def message(attributes, retain=False):
            on_state(hub, SimpleNamespace(
                payload=f"<OWNMsg><Params {attributes}/></OWNMsg>", retain=retain
            ))

        message('setpoint="20.0" mode="MANUAL"', retain=True)
        self.assertIsNone(hub.last_live_setpoint_message)
        message('setpoint="21.0"')
        stamp = hub.last_live_setpoint_message
        self.assertIsNotNone(stamp)
        self.assertEqual(stamp, hub.last_received)
        message('ambient_temperature_value="19.0"')
        self.assertEqual(hub.state.setpoint_c, 21.0)
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        message('setpoint="invalid" humidity="40" ambient_temperature_value="19.1"')
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        message('ambient_temperature_value="19.2"', retain=True)
        self.assertEqual(hub.last_live_setpoint_message, stamp)
        message('setpoint="22.0"', retain=True)
        self.assertIsNone(hub.last_live_setpoint_message)
        message('ambient_temperature_value="19.3"')
        self.assertIsNone(hub.last_live_setpoint_message)
        message('setpoint="22.0"')
        self.assertEqual(hub.state.setpoint_c, 22.0)
        self.assertEqual(hub.last_live_setpoint_message, hub.last_received)
        self.assertIsNotNone(hub.last_live_setpoint_message)


class BoostClockTests(unittest.IsolatedAsyncioTestCase):
    async def test_boost_uses_ha_local_clock_without_timezone_lookup(self):
        boost_method = next(
            method for cls in tree.body if isinstance(cls, ast.ClassDef)
            for method in cls.body if isinstance(method, ast.AsyncFunctionDef)
            and method.name == "async_boost"
        )
        for month, offset in [(1, 1), (7, 2)]:
            now = datetime(2026, month, 15, 12, 30, tzinfo=timezone(timedelta(hours=offset)))
            clock = Mock(return_value=now)
            boost_namespace = {
                "dt_util": SimpleNamespace(now=clock),
                "command_boost": protocol.command_boost,
            }
            exec(compile(ast.fix_missing_locations(ast.Module(
                body=[boost_method], type_ignores=[]
            )), str(SOURCE), "exec"), boost_namespace)
            for duration in (30, 60, 90):
                with self.subTest(month=month, offset=offset, duration=duration):
                    clock.reset_mock()
                    hub = SimpleNamespace(_publish=AsyncMock())
                    await boost_namespace["async_boost"](hub, duration)
                    clock.assert_called_once_with()
                    expected = protocol.command_boost(duration, now)
                    hub._publish.assert_awaited_once_with(expected)
                    payload = hub._publish.await_args.args[0]
                    params = {}
                    for node in ET.fromstring(payload).iter("Params"):
                        params.update(node.attrib)
                    self.assertEqual(params["mode"], "BOOST")
                    self.assertEqual(params["init_date_and_time_validity"], now.strftime("%Y-%m-%dT%H:%M:%S"))
                    self.assertEqual(params["end_date_and_time_validity"], (now + timedelta(minutes=duration)).strftime("%Y-%m-%dT%H:%M:%S"))

    async def test_boost_invalid_duration_does_not_publish(self):
        boost_method = next(
            method for cls in tree.body if isinstance(cls, ast.ClassDef)
            for method in cls.body if isinstance(method, ast.AsyncFunctionDef)
            and method.name == "async_boost"
        )
        boost_namespace = {
            "dt_util": SimpleNamespace(now=lambda: datetime(2026, 1, 15, 12, 30, tzinfo=timezone.utc)),
            "command_boost": protocol.command_boost,
        }
        exec(compile(ast.fix_missing_locations(ast.Module(
            body=[boost_method], type_ignores=[]
        )), str(SOURCE), "exec"), boost_namespace)
        hub = SimpleNamespace(_publish=AsyncMock())
        with self.assertRaises(protocol.ProtocolError):
            await boost_namespace["async_boost"](hub, 15)
        hub._publish.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
