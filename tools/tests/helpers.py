"""Shared setup for the tools tests: puts tools/ on the import path."""
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent.parent
APP = TOOLS.parent
ROOT = APP.parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))
