"""
backend/pc_actions.py

"PC control", scoped down to allowlisted actions and direct user approval.

WHY THIS IS AN ALLOWLIST AND NOT "LET HER RUN COMMANDS":
Gemini's output is, in part, downstream of what it reads off your screen
or the web. If this module let the model pass through an arbitrary
command string, then anything malicious sitting in a webpage, an image,
or a chat message the model reads becomes something that can quietly
execute code on your machine — a classic prompt-injection-to-RCE path.
Restricting the model to picking a NAME from a fixed list defined here
(never a value it invents) closes that off: the worst it can do is
trigger an action YOU pre-approved and wrote yourself.

Model-triggered actions stay disabled unless you explicitly add entries
to ACTIONS. DESKTOP_ACTIONS are UI-only and run after a direct user click.
Every command is a fixed argument list; raw shell strings are never used.
"""

import os
import subprocess
import webbrowser
from typing import Dict, List, Optional, TypedDict


class ActionDef(TypedDict, total=False):
    command: List[str]
    url: str
    description: str


# =============================================================================
# Model-triggered actions remain separately configurable and disabled
# by default. UI-only desktop controls require a direct user click.
# =============================================================================
ACTIONS: Dict[str, ActionDef] = {}

DESKTOP_ACTIONS: Dict[str, ActionDef] = {
    "open_calculator": {
        "command": ["calc.exe"],
        "description": "Opens the Windows Calculator",
    },
    "open_notepad": {
        "command": ["notepad.exe"],
        "description": "Opens Windows Notepad",
    },
    "open_file_explorer": {
        "command": ["explorer.exe"],
        "description": "Opens Windows File Explorer",
    },
} if os.name == "nt" else {}


def available_action_names() -> List[str]:
    return list(ACTIONS.keys())


def available_desktop_action_names() -> List[str]:
    return list(DESKTOP_ACTIONS.keys())


def _execute_action(name: str, actions: Dict[str, ActionDef]) -> Optional[str]:
    """Runs a pre-approved action by exact name. Returns a short status
    string on success, or None if the name isn't in the allowlist (which
    the caller should never produce, but we check again regardless)."""
    action = actions.get(name)
    if action is None:
        print(f"[PC_ACTIONS] Ignored unknown action name: {name!r} (not in allowlist).")
        return None

    try:
        if "url" in action:
            webbrowser.open(action["url"])
            return f"Opened {action['url']}"
        if "command" in action:
            # No shell=True, ever — command is a fixed arg list from this
            # file, not a string the model could inject flags/operators into.
            subprocess.Popen(action["command"])
            return f"Ran: {' '.join(action['command'])}"
    except Exception as e:
        print(f"[PC_ACTIONS] Action {name!r} failed: {e}")
        return None

    return None


def execute_action(name: str) -> Optional[str]:
    return _execute_action(name, ACTIONS)


def execute_desktop_action(name: str) -> Optional[str]:
    return _execute_action(name, DESKTOP_ACTIONS)
