import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from backend import pc_actions
from backend.character import build_system_prompt
from backend.server import DesktopActionRequest, run_desktop_action
from starlette.requests import Request


class DesktopActionTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows app launch actions are Windows-only")
    @patch("backend.pc_actions.subprocess.Popen")
    def test_calculator_action_uses_fixed_command(self, popen):
        result = pc_actions.execute_desktop_action("open_calculator")

        self.assertEqual(result, "Ran: calc.exe")
        popen.assert_called_once_with(["calc.exe"])

    @patch("backend.pc_actions.subprocess.Popen")
    def test_unknown_action_does_not_launch_a_process(self, popen):
        self.assertIsNone(pc_actions.execute_desktop_action("run_arbitrary_command"))
        popen.assert_not_called()

    def test_desktop_actions_are_not_exposed_to_model(self):
        self.assertEqual(pc_actions.available_action_names(), [])
        if os.name == "nt":
            self.assertIn("open_calculator", pc_actions.available_desktop_action_names())

    @staticmethod
    def make_request(origin):
        headers = [(b"origin", origin.encode("ascii"))] if origin else []
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/actions",
            "raw_path": b"/actions",
            "query_string": b"",
            "headers": headers,
            "server": ("127.0.0.1", 8000),
            "client": ("127.0.0.1", 5500),
        }
        return Request(scope)

    def test_cross_site_action_request_is_rejected(self):
        with patch("backend.server.pc_actions.execute_desktop_action") as execute:
            with self.assertRaises(Exception) as context:
                asyncio.run(
                    run_desktop_action(
                        DesktopActionRequest(name="open_calculator"),
                        self.make_request("https://malicious.example"),
                    )
                )

        self.assertEqual(context.exception.status_code, 403)
        execute.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows app launch actions are Windows-only")
    def test_local_frontend_can_request_an_allowlisted_action(self):
        with patch(
            "backend.server.pc_actions.execute_desktop_action",
            return_value="Ran: calc.exe",
        ) as execute:
            result = asyncio.run(
                run_desktop_action(
                    DesktopActionRequest(name="open_calculator"),
                    self.make_request("http://127.0.0.1:5500"),
                )
            )

        self.assertEqual(result["status"], "ok")
        execute.assert_called_once_with("open_calculator")


class GamingPromptTests(unittest.TestCase):
    def test_gaming_mode_adds_gameplay_guidance_only_when_enabled(self):
        memory = Mock()
        memory.state = SimpleNamespace(character_name="Yumi", custom_personality="")
        memory.get_personality_tier.return_value = {
            "tier": "cold",
            "description": "A new acquaintance.",
        }
        memory.get_relevant_facts.return_value = []
        memory.get_diary_entries.return_value = []

        dataset = Mock()
        dataset.is_available.return_value = False

        with (
            patch("backend.character.dataset_loader.get_dataset", return_value=dataset),
            patch("backend.character.persona_loader.format_examples_block", return_value=""),
            patch("backend.character.format_environment_prompt_block", return_value=""),
            patch("backend.character.task_manager.list_tasks", return_value=[]),
        ):
            standard_prompt = build_system_prompt(memory)
            gaming_prompt = build_system_prompt(memory, gaming_mode=True)

        self.assertNotIn("Gaming companion mode is enabled.", standard_prompt)
        self.assertIn("Gaming companion mode is enabled.", gaming_prompt)
        self.assertIn("do not invent game state", gaming_prompt)


if __name__ == "__main__":
    unittest.main()
