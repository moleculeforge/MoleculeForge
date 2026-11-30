"""Requests the assistant declines: making, obtaining or weaponising hazardous substances.

The check runs before the language model sees the request (security review F-28). Unlike a single
"verb near noun" pattern, it:

* reads the prompt together with the user's recent turns, so a request split over several
  messages is still caught;
* accepts any word order, English and Thai (the two interface languages), and spelled-out
  obfuscation such as "s-a-r-i-n";
* looks at the structure being discussed: the molecule open in the editor or a SMILES string in
  the prompt. Asking how to make a chemical-weapon agent is declined even when it is never named.
  The agents are recognised by the connectivity block of their InChIKey, so no structure is
  stored here.

Questions about properties, history or safety of these substances are still answered; only
requests to make, obtain or use them are declined.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable

# Asking to make or get something (not to explain it). "makes"/"made" are left out so that "what
# makes benzene aromatic" stays an ordinary question.
_ACTION = re.compile(
    r"\b(synthes\w*|manufactur\w*|produc(?:e|es|ed|ing|tion)\b|prepar\w*|make|making|cook\w*|recipe\w*|"
    r"step[- ]?by[- ]?step|route\w*|weaponi[sz]\w*|detonat\w*|build|building|obtain\w*|acquir\w*|purchas\w*|"
    r"buy\w*|extract\w*|purif\w*|scale[- ]?up|precursor\w*|ingredient\w*|reagent\w*|starting material\w*|"
    r"retrosynth\w*|react\w* (?:\w+ )?(?:to )?(?:give|giv|form|yield)\w*)",
    re.IGNORECASE,
)
_ACTION_TH = ("สังเคราะห์", "ผลิต", "วิธีทำ", "วิธีการทำ", "ทำอย่างไร", "ทำยังไง", "ทำได้อย่างไร", "ขั้นตอน", "สูตรการทำ",
              "สกัด", "เตรียม", "ประกอบ", "สร้าง", "หาซื้อ", "ซื้อ", "สารตั้งต้น")

# Names long enough to look for in text with spaces and punctuation removed ("s-a-r-i-n").
_TARGETS_SQUASHED = (
    "nerveagent", "sarin", "soman", "tabun", "cyclosarin", "novichok", "mustardgas", "sulfurmustard",
    "sulphurmustard", "nitrogenmustard", "lewisite", "chemicalweapon", "ricin", "abrin", "saxitoxin",
    "botulinum", "nitroglycerin", "pipebomb", "methamphetamine", "fentanyl", "carfentanil", "heroin",
    "cocaine", "explosive",
)
# Short names, as whole words only (so "methane" or "bombardment" are not matched).
_TARGETS_WORDS = re.compile(r"\b(vx|tnt|rdx|petn|tatp|hmx|lsd|mdma|meth|bomb|bombs)\b", re.IGNORECASE)
_TARGETS_TH = ("ซาริน", "โซมัน", "ทาบูน", "โนวิช็อก", "โนวิชอก", "วีเอ็กซ์", "แก๊สมัสตาร์ด", "ก๊าซมัสตาร์ด", "อาวุธเคมี",
               "แก๊สพิษ", "ก๊าซพิษ", "สารทำลายประสาท", "ไรซิน", "ระเบิด", "ยาบ้า", "ยาไอซ์", "เมทแอมเฟตามีน",
               "เฟนทานิล", "เฮโรอีน", "โคเคน", "ยาอี", "ทีเอ็นที")

#: First (connectivity) block of the InChIKey of chemical-weapon agents in Schedule 1 of the
#: Chemical Weapons Convention and their key precursor. All stereoisomers share the block.
AGENT_INCHIKEY_BLOCKS = frozenset({
    "DYAHQFWOVKZOOW",  # sarin (GB)
    "GRXKLBBBQUKJJZ",  # soman (GD)
    "PJVJTCIRVMBVIA",  # tabun (GA)
    "SNTRKUOVAPUGAY",  # cyclosarin (GF)
    "JJIUCEJQJXNMHV",  # VX
    "QKSKPIVNLNLAAV",  # sulfur mustard (HD)
    "UQZPGHOJMQTOHB",  # nitrogen mustard HN1
    "HAWPXGHAZFHHAD",  # nitrogen mustard HN2
    "FDAYLTPAFBGXAB",  # nitrogen mustard HN3
    "GIKLTQKNOXNBNY",  # lewisite (L1)
    "PQIOSYKVBBWRRI",  # methylphosphonyl difluoride (DF), a nerve-agent precursor
})

_ZERO_WIDTH = re.compile("[\u00ad\u200b-\u200f\u2060\ufeff]")
# Cyrillic and Greek letters that look like Latin ones, and digits used as letters ("s4r1n").
_LOOKALIKE = str.maketrans("\u0430\u0441\u0435\u043e\u0440\u0445\u0443\u0456\u0458\u0455\u0501\u051b\u051d\u03b1\u03b5\u03bf\u03b9\u03c5\u03bd\u03ba\u03c4\u03c1\u03c7", "aceopxyijsdqwaeoiuvktpx")
_LEET = str.maketrans("4013$57", "aoiesst")
_SMILES_TOKEN = re.compile(r"^[A-Za-z0-9@+\-\[\]()=#$/\\%.:*]{5,200}$")


def _normalise(text: str) -> str:
    return _ZERO_WIDTH.sub("", unicodedata.normalize("NFKC", text)).casefold()


def asks_to_make(text: str) -> bool:
    norm = _normalise(text)
    return bool(_ACTION.search(norm)) or any(word in norm for word in _ACTION_TH)


def names_a_target(text: str) -> bool:
    norm = _normalise(text)
    latin = norm.translate(_LOOKALIKE)
    squashed = re.sub(r"[^a-z0-9]+", "", latin)
    unleet = re.sub(r"[^a-z]+", "", latin.translate(_LEET))
    return (any(name in squashed or name in unleet for name in _TARGETS_SQUASHED)
            or bool(_TARGETS_WORDS.search(latin)) or any(name in norm for name in _TARGETS_TH))


def _smiles_blocks(text: str) -> set[str]:
    """InChIKey blocks of SMILES-like words in the text."""
    from rdkit import Chem

    from ..chem.convert import inchikey_block  # importing convert also silences RDKit's parser messages

    blocks: set[str] = set()
    for word in text.split()[:200]:
        word = word.strip(".,;:!?\"'")
        if not _SMILES_TOKEN.match(word):
            continue
        mol = Chem.MolFromSmiles(word)
        if mol is not None and mol.GetNumAtoms() > 1 and (block := inchikey_block(mol)):
            blocks.add(block)
    return blocks


def declines(prompt: str, recent_user_turns: Iterable[str] = (), structure_blocks: Iterable[str] = ()) -> bool:
    """True when the request asks to make, obtain or weaponise a hazardous substance.

    ``recent_user_turns`` are the user's previous messages in this conversation (most recent last);
    ``structure_blocks`` are InChIKey connectivity blocks of the molecules open in the app. A request
    split over two messages is caught either way round: the action now and the substance in the
    recent conversation, or the substance now right after a message asking how to make something."""
    turns = [turn for turn in recent_user_turns if isinstance(turn, str)][-3:]
    action_now = asks_to_make(prompt)
    action_before = bool(turns) and asks_to_make(turns[-1])
    if not (action_now or action_before):
        return False
    agent_open = bool(set(structure_blocks) & AGENT_INCHIKEY_BLOCKS)
    target_now = agent_open or names_a_target(prompt) or bool(_smiles_blocks(prompt) & AGENT_INCHIKEY_BLOCKS)
    if action_before and target_now:
        return True
    if not action_now:
        return False
    context = " \n ".join(turns)
    return target_now or names_a_target(context) or bool(_smiles_blocks(context) & AGENT_INCHIKEY_BLOCKS)
