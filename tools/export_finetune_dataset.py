#!/usr/bin/env python3
"""
tools/export_finetune_dataset.py
CLI utility to export dataset/Tsundere_dataset.txt into Google Gemini and OpenAI fine-tuning JSONL formats.

Usage:
    python3 tools/export_finetune_dataset.py
"""

import os
import sys

# Add project root to sys.path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend.dataset_loader import get_dataset


def main():
    ds = get_dataset()
    if not ds.is_available():
        print("[ERROR] Tsundere dataset file not found or empty.")
        sys.exit(1)

    print(f"Loaded dataset: {ds.file_path}")
    info = ds.get_info()
    print(f"Total lines: {info['line_count']}")
    print(f"Signature scenarios: {info['signature_scenarios_count']}")
    print(f"Categories: {info['categories_count']}")
    print(f"Total dialogue pairs: {info['total_dialogue_pairs']}")

    print("\nExporting fine-tuning datasets...")
    result = ds.export_finetuning_datasets()
    print(f"[SUCCESS] Exported {result['records_count']} records:")
    print(f"  - Google Gemini JSONL: {result['gemini_finetune_dataset']}")
    print(f"  - OpenAI JSONL:        {result['openai_finetune_dataset']}")


if __name__ == "__main__":
    main()
