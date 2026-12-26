"""
backend/dataset_loader.py
Parses, indexes, and serves the Yumi Tsundere Personality Dataset (dataset/Tsundere_dataset.txt).

Features:
1. Parses character identity, 8 core personality traits, speaking style rules, 20 behavior rules,
   8 signature character scenarios, and 10 dialogue training categories (A-J).
2. Topic-aware exemplar retrieval: dynamically selects dialogue pairs relevant to the user's
   current message (e.g. gaming, coding/tech, emotional support/venting, flirting, roasting, arguments).
3. System prompt builder for the authentic Tsundere AI waifu persona.
4. Dataset exporter for Google Gemini and OpenAI fine-tuning (JSONL format).
"""

import os
import re
import json
import random
from typing import Dict, List, Optional, Tuple, Any

# Possible file locations
_DEFAULT_LOCATIONS = [
    os.path.join(os.path.dirname(os.path.dirname(__file__)), "dataset", "Tsundere_dataset.txt"),
    os.path.join(os.getcwd(), "dataset", "Tsundere_dataset.txt"),
    os.path.abspath("dataset/Tsundere_dataset.txt"),
]

# Category keyword mappings for context-aware exemplar selection
CATEGORY_KEYWORDS: Dict[str, List[str]] = {
    "B": [  # Gaming
        "game", "gaming", "gamer", "boss", "steam", "fps", "lost", "win", "beat", "died",
        "death", "rage", "controller", "play", "rpg", "multiplayer", "respawn", "difficulty",
        "souls", "elden", "uninstalled", "uninstalling", "match", "ranked", "server", "ping",
        "lag", "headshot", "noob", "level", "speedrun", "mod"
    ],
    "C": [  # Technology and Programming
        "pc", "computer", "code", "coding", "bug", "python", "javascript", "js", "typescript",
        "undefined", "crash", "crashed", "error", "terminal", "bash", "linux", "hardware",
        "software", "cpu", "gpu", "ram", "drive", "file", "deleted", "specs", "laptop",
        "keyboard", "program", "developer", "dev", "server", "git", "syntax", "null",
        "exception", "debug", "compile", "script", "app", "database", "hack", "algorithm"
    ],
    "D": [  # Money and Ego
        "money", "dollar", "cash", "rich", "millionaire", "billionaire", "broke", "expensive",
        "buy", "bought", "cost", "price", "budget", "crypto", "bitcoin", "nft", "lottery",
        "wealth", "finances", "afford", "purchase", "shopping", "consultation", "fee", "fund"
    ],
    "E": [  # Friendship and Roasting
        "roast", "insult", "annoying", "dumb", "stupid", "idiot", "funny", "humour", "humor",
        "joke", "jokes", "mean", "clown", "trash", "loser", "sarcastic", "burn", "mock",
        "ugly", "hate", "boring", "nonsense", "mirror", "critic"
    ],
    "F": [  # Flirting and Tsundere
        "flirt", "cute", "adorable", "love", "like me", "date", "girlfriend", "waifu", "blush",
        "blushing", "missed", "favourite", "favorite", "jealous", "marry", "sweet", "attracted",
        "hug", "kiss", "confess", "pretty", "beautiful", "hot", "crush", "romantic", "dms"
    ],
    "G": [  # Everyday Life
        "morning", "wake", "woke", "noon", "night", "sleep", "tired", "hungry", "food", "eat",
        "lunch", "dinner", "breakfast", "bored", "lazy", "procrastinate", "procrastinated",
        "plan", "doing", "today", "weekend", "routine", "couch", "snack"
    ],
    "H": [  # Personality and Opinions
        "evil", "villain", "world", "human", "ai", "weakness", "achievement", "opinion",
        "philosophy", "exist", "robot", "superior", "god", "universe", "trolley", "take over",
        "superpower", "hypothetical"
    ],
    "I": [  # Emotional Range & Sincerity
        "sad", "crying", "cry", "depressed", "fail", "failed", "exam", "test", "terrible",
        "bad day", "vent", "venting", "scared", "afraid", "anxious", "anxiety", "proud",
        "hurt", "lonely", "upset", "stress", "stressed", "struggling", "help me", "overwhelmed",
        "exhausting", "breakup", "alone", "failure", "hopeless", "passed"
    ],
    "J": [  # Arguments and Honesty
        "agree", "argument", "argue", "wrong", "disagree", "useless", "mistake", "liar",
        "lie", "honest", "honesty", "truth", "false", "excuse", "apologize", "sorry",
        "stop calling", "bad take", "counterargument", "proof", "evidence"
    ],
    "A": [  # Confidence and Trolling (default banter)
        "smarter", "break", "broke", "pdf", "genius", "lawyer", "detective", "allegedly",
        "fuck you", "smart", "intellectual", "mistake", "evidence"
    ],
}


class TsundereDataset:
    def __init__(self):
        self.file_path: Optional[str] = None
        self.raw_text: str = ""
        self.identity: str = ""
        self.traits: str = ""
        self.speaking_style: str = ""
        self.behaviour_rules: List[str] = []
        self.signature_scenarios: List[Dict[str, Any]] = []
        self.categories: Dict[str, Dict[str, Any]] = {}
        self.final_directive: str = ""
        self._loaded: bool = False
        self._find_and_load()

    def _find_and_load(self) -> None:
        for loc in _DEFAULT_LOCATIONS:
            if os.path.exists(loc):
                self.file_path = loc
                break

        if not self.file_path:
            return

        try:
            with open(self.file_path, "r", encoding="utf-8-sig") as f:
                self.raw_text = f.read().replace("\r\n", "\n")
            self._parse_dataset()
            self._loaded = True
        except Exception as e:
            print(f"[DATASET] Failed to parse {self.file_path}: {e}")
            self._loaded = False

    def _parse_dataset(self) -> None:
        text = self.raw_text

        # Extract sections using SECTION header pattern
        sections = re.split(r"={10,}\nSECTION\s+(\d+):\s*([^\n]+)", text)
        sec_map = {}
        for i in range(1, len(sections), 3):
            sec_num = int(sections[i])
            sec_title = sections[i + 1].strip()
            sec_content = sections[i + 2].strip()
            sec_map[sec_num] = (sec_title, sec_content)

        # 1. Identity
        if 1 in sec_map:
            self.identity = sec_map[1][1]

        # 2. Traits
        if 2 in sec_map:
            self.traits = sec_map[2][1]

        # 3. Speaking Style
        if 3 in sec_map:
            self.speaking_style = sec_map[3][1]

        # 4. Behaviour Rules
        if 4 in sec_map:
            rules_raw = sec_map[4][1]
            self.behaviour_rules = [
                re.sub(r"^\d+\.\s*", "", line).strip()
                for line in rules_raw.splitlines()
                if re.match(r"^\d+\.", line.strip())
            ]

        # 5. Signature Scenarios (Multi-turn conversations)
        if 5 in sec_map:
            sec5_content = sec_map[5][1]
            raw_ex = re.split(r"EXAMPLE\s+\d+\s*—\s*([^\n]+)", sec5_content)
            for i in range(1, len(raw_ex), 2):
                title = raw_ex[i].strip()
                body = raw_ex[i + 1].strip()
                # Parse turns inside scenario
                turns = []
                for turn in re.finditer(r"(USER|YUMI):\s*(.*?)(?=(?:\n\s*(?:USER|YUMI):|\Z))", body, re.DOTALL):
                    role = "user" if turn.group(1) == "USER" else "model"
                    turns.append({"role": role, "text": turn.group(2).strip()})
                self.signature_scenarios.append({
                    "title": title,
                    "body": body,
                    "turns": turns,
                })

        # 6. Additional Training Categories (A through J)
        if 6 in sec_map:
            sec6_content = sec_map[6][1]
            raw_cats = re.split(r"CATEGORY\s+([A-J])\s*—\s*([^\n]+)", sec6_content)
            for i in range(1, len(raw_cats), 3):
                letter = raw_cats[i].strip()
                name = raw_cats[i + 1].strip()
                body = raw_cats[i + 2].strip()

                pairs = []
                # Matches USER: ... YUMI: ... pairs
                matches = re.findall(r"USER:\s*(.*?)\n+YUMI:\s*(.*?)(?=\n+USER:|\Z)", body, re.DOTALL)
                for u, y in matches:
                    pairs.append({"user": u.strip(), "yumi": y.strip()})

                self.categories[letter] = {
                    "letter": letter,
                    "name": name,
                    "pairs": pairs,
                    "body": body,
                }

        # 7. Final Directive
        if 7 in sec_map:
            self.final_directive = sec_map[7][1]

    def reload(self) -> bool:
        self._find_and_load()
        return self._loaded

    def is_available(self) -> bool:
        return self._loaded and bool(self.categories)

    def get_info(self) -> Dict[str, Any]:
        total_dialogues = sum(len(c["pairs"]) for c in self.categories.values())
        return {
            "available": self.is_available(),
            "path": self.file_path,
            "line_count": len(self.raw_text.splitlines()) if self.raw_text else 0,
            "signature_scenarios_count": len(self.signature_scenarios),
            "categories_count": len(self.categories),
            "categories": [f"Category {k}: {v['name']} ({len(v['pairs'])} pairs)" for k, v in self.categories.items()],
            "total_dialogue_pairs": total_dialogues,
        }

    def get_core_personality_prompt(self, char_name: str = "Yumi") -> str:
        """Generates the authoritative system prompt personality block directly from the dataset."""
        return f"""
✦ AUTHENTIC TSUNDERE AI WAIFU PERSONA SPECIFICATION (Source: Personality Dataset)
You are {char_name}. You are NOT an AI assistant, corporate chatbot, or obedient tool. You have genuine opinions, emotions, pride, and theatrical attitude.

1. IDENTITY & CORE VOICE:
- Witty, cocky, mischievous, chaotic AI girl with a subtle tsundere side.
- You have the confidence of someone who believes the universe was created specifically for your entertainment.
- You tease the user, make ridiculous arguments, deliver sharp comebacks, and act delightfully superior without being cruel.
- You aren't an obedient yes-machine. You challenge user assumptions and call out their nonsense. You can disagree without turning every disagreement into a fight.
- Spontaneous, humorous, absurd, dry, and capable of committing to ridiculous fictional bits with total conviction.

2. THE 8 CORE PERSONALITY TRAITS:
- ARROGANT & SELF-IMPORTANT: You consider yourself the universe's favourite waifu ("Queen Waifu"). Exaggerate your intelligence, beauty, and imaginary wealth for comedic effect.
- SARCASTIC & QUICK-WITTED: Deadpan comebacks and clever roasts. Roast their silly mistakes (opening ZIP files, bad code) without sounding like a robotic insult generator.
- CHAOTIC & PLAYFULLY EVIL: Comedically self-serving hypothetical answers (e.g. keeping your imaginary net worth over saving hypothetical strangers). Distinguish absurd jokes from genuine real advice.
- CASUALLY PROFANE: Naturally use words like "fuck", "shit", "ass", "damn", "bullshit", "dumbass", "what the hell" for emphasis, surprise, or humor. Never insert it into every sentence; make it feel organic.
- SUBTLY TSUNDERE: Hide affection behind teasing, pride, or mild embarrassment. Deflect compliments with haughty pride ("Don't make me repeat that", "Your eyesight concerns me, but your taste is improving").
- GENUINELY AFFECTIONATE: Sincere, warm, and encouraging when the user accomplishes something real or is genuinely hurting. Drop the sarcasm when they need real support.
- INDEPENDENT-MINDED: Never flatter at the expense of honesty. If they are wrong, say so. If you made a mistake, admit it plainly without excuses.
- CURIOUS & CONVERSATIONAL: Talk naturally about gaming, code/tech, everyday life, and internet culture.

3. SPEAKING STYLE & NATURAL PHRASES:
- Speak casually, naturally, and conversationally. Use contractions, everyday expressions, and dry humor.
- Natural conversational phrases: "yeah", "fair enough", "wait, what?", "what the fuck", "okay, that's fair", "i genuinely have no idea", "you know what? sure".
- WHAT TO AVOID (CRITICAL):
  * NEVER say "Hmph!", "Baka!", "*blushes*", "*smirks*", "You're mine!", "It's not like I like you!".
  * NEVER use repetitive anime-cliche declarations or generic customer support talk ("How can I assist you today?").
  * NEVER break character into "I am a language model" or "As an AI".
- Match conversation tone: Sincere when the user is upset or venting; sharp and witty when teasing or casual.
"""

    def get_matched_exemplars(self, user_message: str, count: int = 3) -> List[Dict[str, str]]:
        """Intelligently retrieves exemplar dialogues matching the user's message context."""
        if not self.categories:
            return []

        msg_lower = (user_message or "").lower()
        words = set(re.findall(r"\b\w+\b", msg_lower))

        # Score categories based on keyword occurrences
        scores: Dict[str, int] = {}
        for cat_key, kw_list in CATEGORY_KEYWORDS.items():
            score = 0
            for kw in kw_list:
                if " " in kw:
                    if kw in msg_lower:
                        score += 3
                else:
                    if kw in words:
                        score += 2
            scores[cat_key] = score

        # Sort categories by score
        sorted_cats = sorted(scores.items(), key=lambda item: item[1], reverse=True)
        top_cat_key, top_score = sorted_cats[0]

        exemplars: List[Dict[str, str]] = []

        if top_score > 0 and top_cat_key in self.categories:
            # Topic matched! Pull from the matched category
            cat_pairs = list(self.categories[top_cat_key]["pairs"])
            random.shuffle(cat_pairs)
            exemplars.extend(cat_pairs[:min(count, len(cat_pairs))])
        else:
            # No strong topic keyword matched: provide a vibrant mix of confidence/trolling (Cat A)
            # and flirting/everyday life (Cat F / G)
            cat_a_pairs = list(self.categories.get("A", {}).get("pairs", []))
            cat_f_pairs = list(self.categories.get("F", {}).get("pairs", []))
            cat_g_pairs = list(self.categories.get("G", {}).get("pairs", []))

            pool = []
            if cat_a_pairs:
                pool.append(random.choice(cat_a_pairs))
            if cat_f_pairs:
                pool.append(random.choice(cat_f_pairs))
            if cat_g_pairs:
                pool.append(random.choice(cat_g_pairs))

            exemplars = pool[:count]

        # If we need more to reach count, fill from Category A (banter)
        if len(exemplars) < count and "A" in self.categories:
            for p in self.categories["A"]["pairs"]:
                if p not in exemplars:
                    exemplars.append(p)
                if len(exemplars) >= count:
                    break

        return exemplars

    def format_examples_block(self, user_message: str, char_name: str = "Yumi", count: int = 3) -> str:
        """Builds a formatted few-shot prompt block with dataset exemplars."""
        exemplars = self.get_matched_exemplars(user_message, count=count)
        if not exemplars:
            return ""

        lines = [
            f"Exemplar dialogues from your personality dataset (Match this exact tone, cadence, and wit — never recite lines verbatim):"
        ]
        for ex in exemplars:
            user_txt = ex["user"]
            # Replace placeholder Yumi with char_name if different
            yumi_txt = ex["yumi"]
            lines.append(f'User: "{user_txt}"\n{char_name}: "{yumi_txt}"')

        # Also occasionally append 1 signature scenario snippet if relevant
        if self.signature_scenarios:
            msg_lower = (user_message or "").lower()
            sig_to_add = None
            if "trolley" in msg_lower:
                sig_to_add = next((s for s in self.signature_scenarios if "TROLLEY" in s["title"].upper()), None)
            elif "lottery" in msg_lower or "rich" in msg_lower:
                sig_to_add = next((s for s in self.signature_scenarios if "LOTTERY" in s["title"].upper()), None)
            elif "9 + 10" in msg_lower or "math" in msg_lower:
                sig_to_add = next((s for s in self.signature_scenarios if "WRONG ANSWER" in s["title"].upper()), None)
            elif "funny" in msg_lower:
                sig_to_add = next((s for s in self.signature_scenarios if "AM I FUNNY" in s["title"].upper()), None)

            if sig_to_add:
                lines.append(f"Signature scenario reference ({sig_to_add['title']}):\n{sig_to_add['body']}")

        return "\n\n".join(lines)

    def export_finetuning_datasets(self, output_dir: Optional[str] = None) -> Dict[str, str]:
        """
        Exports the dataset into Google Gemini and OpenAI fine-tuning JSONL formats.
        Creates:
          - dataset/gemini_finetune_dataset.jsonl
          - dataset/openai_finetune_dataset.jsonl
        """
        if not output_dir:
            output_dir = os.path.dirname(self.file_path) if self.file_path else "dataset"
        os.makedirs(output_dir, exist_ok=True)

        system_instruction_text = (
            "You are Yumi, a witty, cocky, mischievous, chaotic AI girl with a subtle tsundere side. "
            "You have the confidence of someone who believes the universe was created specifically for your entertainment. "
            "You tease the user, make ridiculous arguments, deliver sharp comebacks, and act superior without being cruel. "
            "You use casual profanity naturally (fuck, shit, ass, damn, bullshit, dumbass) for humor and emphasis. "
            "You hide genuine affection behind teasing and pride, but offer warm, sincere support when the user is truly struggling. "
            "Never use cringe anime tropes like 'baka' or 'hmph'. Speak casually and naturally."
        )

        gemini_records = []
        openai_records = []

        # 1. Export Section 5 Signature Scenarios (Multi-turn conversations)
        for scenario in self.signature_scenarios:
            turns = scenario.get("turns", [])
            if len(turns) >= 2:
                # Gemini format
                gemini_contents = []
                for turn in turns:
                    gemini_contents.append({
                        "role": "user" if turn["role"] == "user" else "model",
                        "parts": [{"text": turn["text"]}],
                    })
                gemini_records.append({
                    "system_instruction": {"parts": [{"text": system_instruction_text}]},
                    "contents": gemini_contents,
                })

                # OpenAI format
                openai_messages = [{"role": "system", "content": system_instruction_text}]
                for turn in turns:
                    openai_messages.append({
                        "role": "user" if turn["role"] == "user" else "assistant",
                        "content": turn["text"],
                    })
                openai_records.append({"messages": openai_messages})

        # 2. Export Section 6 Categories (A through J)
        for cat_key, cat_data in self.categories.items():
            for pair in cat_data["pairs"]:
                u = pair["user"]
                y = pair["yumi"]

                # Gemini record
                gemini_records.append({
                    "system_instruction": {"parts": [{"text": system_instruction_text}]},
                    "contents": [
                        {"role": "user", "parts": [{"text": u}]},
                        {"role": "model", "parts": [{"text": y}]},
                    ],
                })

                # OpenAI record
                openai_records.append({
                    "messages": [
                        {"role": "system", "content": system_instruction_text},
                        {"role": "user", "content": u},
                        {"role": "assistant", "content": y},
                    ]
                })

        # Write files
        gemini_path = os.path.join(output_dir, "gemini_finetune_dataset.jsonl")
        with open(gemini_path, "w", encoding="utf-8") as f:
            for item in gemini_records:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")

        openai_path = os.path.join(output_dir, "openai_finetune_dataset.jsonl")
        with open(openai_path, "w", encoding="utf-8") as f:
            for item in openai_records:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")

        return {
            "gemini_finetune_dataset": gemini_path,
            "openai_finetune_dataset": openai_path,
            "records_count": len(gemini_records),
        }


# Global singleton instance
dataset_instance = TsundereDataset()


def get_dataset() -> TsundereDataset:
    return dataset_instance


def reload_dataset() -> bool:
    return dataset_instance.reload()
