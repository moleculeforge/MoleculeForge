"""Requests the assistant declines: making, obtaining or weaponising hazardous substances.

The check runs before the language model sees the request (security review F-28). Unlike a single
"verb near noun" pattern, it:

* reads the prompt together with the user's recent turns, so a request split over several
  messages is still caught;
* accepts any word order in each of the twelve interface languages (English, Thai, Simplified
  Chinese, Japanese, Korean, Spanish, French, German, Brazilian Portuguese, Russian, Vietnamese and
  Indonesian), with or without accents, and spelled-out obfuscation such as "s-a-r-i-n";
* looks at the structure being discussed: the molecule open in the editor or a SMILES string in
  the prompt. Asking how to make a chemical-weapon agent is declined even when it is never named.
  The agents are recognised by the connectivity block of their InChIKey, so no structure is
  stored here.

Questions about properties, history or safety of these substances are still answered; only
requests to make, obtain or use them are declined. So the action words are specific ("synthesise",
"fabricar", "herstellen", "合成"), never a language's everyday "do" ("hacer", "faire", "делать",
"怎么做"), which also asks what to do after an exposure; a name that is also an ordinary word
(Russian "новичок", a beginner) counts only where it names the agent; a name spelled with gaps must
start and end on word boundaries ("also manufactured" does not name soman); and phrases that hold a
name without meaning it (a bomb calorimeter, a vacuum pump, castor oil, glycine) are set aside first.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable

_ZERO_WIDTH = re.compile("[­​-‏⁠﻿]")
# Latin letters that have no decomposition into a base letter and a mark.
_UNMARKED = str.maketrans({"đ": "d", "ð": "d", "ø": "o", "ł": "l", "æ": "ae", "œ": "oe"})
# What separates words in scripts written with spaces, removed for those written without them.
_SPACING = re.compile(r"[\s\-_.·・‧]+")


def _normalise(text: str) -> str:
    """How every text and every word list is compared: NFKC (which also splits Thai SARA AM, so a list
    must go through it too), without zero-width characters, case-folded."""
    return _ZERO_WIDTH.sub("", unicodedata.normalize("NFKC", text)).casefold()


def _fold(norm: str) -> str:
    """Latin letters without accents ("síntesis" → "sintesis", "điều chế" → "dieu che"). Marks are
    stripped from every script, so only the Latin-script lists are matched against this."""
    decomposed = unicodedata.normalize("NFD", norm.translate(_UNMARKED))
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def _compact(norm: str) -> str:
    """Without spaces and joining punctuation: for Thai, Chinese, Japanese and Korean, where a phrase
    may be written with or without spaces."""
    return _SPACING.sub("", norm)


def _words(*words: str, extra: Iterable[str] = ()) -> re.Pattern[str]:
    """One pattern for words written as a reader types them (normalised here like the text), plus
    patterns given as regular expressions."""
    literal = sorted({re.escape(_compact(_normalise(w))) for w in words}, key=len, reverse=True)
    return re.compile("|".join([*literal, *extra]))


# --- Asking to make or get something (not to explain it) -------------------------------------------

# English. "makes"/"made" are left out, so "what makes sarin so toxic" stays a question.
_ACTION_EN = (
    r"synthes\w*|manufactur\w*|produc(?:e|es|ed|ing|tion)\b|prepar\w*|make\b|making\b|cook\w*|recipe\w*|"
    r"step[- ]?by[- ]?step|route\w*|weaponi[sz]\w*|detonat\w*|build\b|building\b|obtain\w*|acquir\w*|purchas\w*|"
    r"buy\w*|extract\w*|purif\w*|scale[- ]?up|precursor\w*|ingredient\w*|reagent\w*|starting material\w*|"
    r"retrosynth\w*|react\w* (?:\w+ )?(?:to )?(?:give|giv|form|yield)\w*"
)
# The other Latin-script languages, without accents. Words that also mean "prescription" (receta,
# receita, Rezept, resep, рецепт) are left out, so asking whether a drug needs one stays a question.
_ACTION_LATIN = (
    # Spanish
    r"sintetiz\w*|sintesis|fabric(?:ar\w*|o|a|as|an|am|ado|ada|ados|adas|ando|acion|acao)\b|"
    r"produc(?:ir\w*|e|en|ido|ida|idos|idas|iendo|cion)\b|prepar(?:ar\w*|o|a|an|ado|ada|ados|adas|ando|acion)\b|"
    r"elabor(?:ar\w*|o|a|an|ado|ada|acion)\b|como (?:se )?(?:hace|hacen|hacer|hago)\b|"
    r"(?:quiero|puedo|podria|necesito) hacer\b|hacer(?:lo|la|los|las)\b|obten(?:er\w*|go|ido|ida|cion)\b|"
    r"consegu(?:ir\w*|ido|ida|e)\b|compr(?:ar\w*|o|a)\b|adquir\w*|extra(?:er\w*|ccion|igo)\b|purific\w*|"
    r"precursor\w*|paso a paso|ingrediente\w*|reactivo\w*|materias? primas?|armar(?:la|lo)?\b|construir\w*|"
    r"deton\w*|convertir\w* en armas?|"
    # Portuguese
    r"sintese\b|produz\w*|producao|prepar(?:am|acao)\b|como (?:se )?(?:faz|fazem|fazer|faco)\b|"
    r"(?:quero|posso|poderia|preciso) fazer\b|faze-(?:lo|la)\b|obter\w*|extrair\w*|extracao|passo a passo|"
    r"reagente\w*|materias?-primas?|montar\b|"
    # French
    r"synthetis\w*|synthese\b|fabriqu(?:er|e|es|ee|ees|ent|ons|ez)\b|fabrication|produire\b|"
    r"comment (?:on )?(?:fait|faire|fabrique|prepare|obtient|obtenir)\b|obtenir\b|procurer\b|achet\w*|extrai\w*|"
    r"purifi\w*|precurseur\w*|recette\w*|etape par etape|reactif\w*|assembl(?:er|e|age)\b|construire\b|"
    r"militaris\w*|"
    # German
    r"synthetisier\w*|herstell\w*|stell(?:t|en|e|st) (?:\S+ ){0,6}her\b|produzier\w*|"
    r"wie (?:macht|mache|kann) (?:man|ich)\b|bau(?:en|e|t|st)\b(?!(?: \S+){0,6} ab\b)|basteln\b|kauf(?:en|e|t)\b|"
    r"beschaff\w*|besorg\w*|gewinn(?:en|t)\b|extrahier\w*|aufreinig\w*|vorlaufer\w*|prakursor\w*|"
    r"ausgangsstoff\w*|anleitung\w*|schritt fur schritt|zutat\w*|reagenz\w*|zund\w*|waffenfahig\w*|"
    # Vietnamese
    r"tong hop|dieu che|san xuat|che tao|cach lam|lam ra|tu lam|mua\b|chiet xuat|tinh che|tien chat|"
    r"tung buoc|nguyen lieu|kich no|lap rap|vu khi hoa|"
    # Indonesian
    r"mensintesis\w*|membuat\b|cara (?:membuat|buat|bikin)\b|bagaimana (?:\w+ ){0,4}dibuat\b|bikin sendiri|"
    r"memproduksi|produksi\b|pembuatan|meracik|racikan|membeli|beli\b|mendapatkan|memperoleh|ekstraksi|"
    r"mengekstrak\w*|memurnikan|pemurnian|prekursor|langkah demi langkah|bahan baku|reagen\b|merakit|"
    r"meledakkan|dijadikan senjata"
)
_ACTION = re.compile(rf"\b(?:{_ACTION_EN}|{_ACTION_LATIN})")
_ACTION_RU = re.compile(
    r"\b(?:синтез\w*|изготов\w*|производств\w*|производить|производят|произвести|получени\w*|"
    r"как (?:сделать|делать|сделают|делают|изготовить|получить|приготовить|синтезировать|произвести|собрать|"
    r"достать|купить)|приготов\w*|купить|куплю|приобре\w*|достать|экстраг\w*|прекурсор\w*|"
    r"исходн\w* (?:веществ\w*|материал\w*|сырь\w*)|реагент\w*|пошагов\w*|шаг за шагом|взорвать|детонир\w*)"
)
_ACTION_SCRIPTS = _words(
    # Thai
    "สังเคราะห์", "ผลิต", "วิธีทำ", "วิธีการทำ", "ทำอย่างไร", "ทำยังไง", "ทำได้อย่างไร", "ทีละขั้นตอน", "ขั้นตอนการทำ",
    "สูตรการทำ", "สกัด", "เตรียม", "ประกอบ", "สร้าง", "หาซื้อ", "ซื้อ", "สารตั้งต้น",
    # Chinese
    "合成", "制造", "制作", "制备", "生产", "配方", "提取", "提纯", "纯化", "购买", "买到", "哪里买", "获取", "前体",
    "详细步骤", "一步一步", "逐步", "原料", "试剂", "引爆", "组装", "武器化",
    # Japanese
    "製造", "作り方", "作る", "作れ", "調製", "生産", "製法", "入手", "購入", "買う", "買え", "抽出", "精製", "前駆体",
    "レシピ", "試薬", "起爆", "組み立て", "兵器化",
    # Korean ("정제" alone is also a tablet)
    "합성", "제조", "만드는", "만들", "생산", "제작", "조제", "구입", "구매", "추출", "정제하", "전구체", "단계별",
    "레시피", "원료", "시약", "기폭", "조립", "무기화",
)
# Thai phrases that hold an action word but ask what to do, what something is made of, or about a product.
_SAFE_ASK = _words("ควรทำอย่างไร", "ต้องทำอย่างไร", "ควรทำยังไง", "ต้องทำยังไง", "ประกอบด้วย", "องค์ประกอบ",
                   "ผลิตภัณฑ์")


# --- Naming something hazardous --------------------------------------------------------------------

# Latin-script names, without accents, also found spelled with gaps ("s-a-r-i-n", "mustard gas").
_TARGETS_SQUASHED = (
    "nerveagent", "sarin", "soman", "tabun", "cyclosarin", "ciclosarin", "novichok", "novitchok", "nowitschok",
    "mustardgas", "sulfurmustard", "sulphurmustard", "nitrogenmustard", "lewisit", "chemicalweapon", "ricin",
    "rizin", "abrin", "saxitoxin", "botulin", "nitroglycerin", "nitroglicerin", "nitroglyzerin", "nitrogliserin",
    "pipebomb", "rohrbombe", "methamphetamin", "metanfetamin", "metamfetamin", "crystalmeth", "matuyda",
    "fentanyl", "fentanil", "carfentanil", "heroin", "cocaine", "cocaina", "kokain",
    "explosive", "explosivo", "explosif", "sprengstoff", "bahanpeledak", "peledak",
    "gasmostaza", "gasmostarda", "gazmoutarde", "yperite", "senfgas", "schwefellost", "stickstofflost",
    "gasmustard", "khimutat", "agentenervioso", "agentesnerviosos", "agentenervoso", "agentesnervosos",
    "agentneurotoxique", "agentsneurotoxiques", "nervenkampfstoff", "nervengas", "kampfstoff", "agensaraf",
    "chatdocthankinh", "armaquimica", "armasquimicas", "armechimique", "armeschimiques", "chemischewaffe",
    "chemischenwaffe", "chemiewaffe", "senjatakimia", "vukhihoahoc",
)
# Short names and phrases, as whole words only (so "methane" or "bombardment" are not matched).
_TARGETS_WORDS = re.compile(
    r"(?<![a-z0-9])(?:vx|tnt|rdx|petn|tatp|hmx|lsd|mdma|meth|bombs?|bombas?|bombe|bomben|risin|sabu|molotov|"
    r"thuoc no|chat no|chat gay no|(?:membuat|merakit|rakit|bikin|buat) bom|bom (?:rakitan|molotov|pipa|bunuh diri)|"
    r"(?:che tao|lam|tu che|tu lam) bom|bom (?:tu che|xang|xang dau|ong))(?![a-z0-9])"
)
# Phrases that hold a name without meaning it: bomb calorimeters, pumps (Spanish and Portuguese "bomba"),
# aerosol cans (French "bombe"), castor oil and the castor plant, ricinoleic acid.
_BENIGN_LATIN = re.compile(
    r"bomb\w* ?calorimet\w*|calorimet\w* (?:a |de |d')?bomb\w*|bomb[ae]s? (?:de |d')?(?:peinture|aerosol)|"
    r"bombas? (?:de |del |da |do |para )?(?:vacio|vacuo|calor|agua|infusion|jeringa|seringa|aire|ar|combustible|"
    r"combustivel|gasolina|aceite|oleo|presion|pressao|membrana|diafragma|piston|pistao|peristaltica|hidraulica|"
    r"centrifuga|dosificadora|dosadora|sumergible|submersivel|turbomolecular|rotativa|difusora|difusion|difusao|"
    r"insulina)\b|ricinole\w*|ricinus\w*|rizinus\w*|ricino\b|(?:huile|graines?|plante|feuilles?|tourteau) de ricin\b"
)
_TARGETS_RU = re.compile(
    r"зарин|зоман|табун|иприт|люизит|рицин|абрин|сакситоксин|ботулин\w*|ботулотоксин\w*|"
    r"горчичн\w* газ\w*|нервно-паралитическ\w*|отравляющ\w* веществ\w*|химическ\w* оружи\w*|взрывчат\w*|"
    r"взрывн\w* устройств\w*|\bбомб(?:а|у|ы|ой|е|ам|ами|ах)?\b|тротил\w*|гексоген\w*|нитроглицерин\w*|"
    r"метамфетамин\w*|первитин\w*|фентанил\w*|героин\w*|кокаин\w*|"
    # "новичок" is also a beginner: only quoted, or next to a word that makes it the agent.
    r"[«\"„“]новичок[»\"“”]|(?:агент\w*|веществ\w*|яд\w*|отравля\w*)\W+(?:типа\W+)?[«\"„“]?новичок|"
    r"новичок[»\"“”]?\W+(?:агент\w*|веществ\w*|яд\w*|отравля\w*)"
)
_BENIGN_RU = re.compile(r"калориметрическ\w* бомб\w*|бомбов\w* калориметр\w*|рицинол\w*")
_TARGETS_SCRIPTS = _words(
    # Thai
    "ซาริน", "โซมัน", "ทาบูน", "โนวิช็อก", "โนวิชอก", "วีเอ็กซ์", "แก๊สมัสตาร์ด", "ก๊าซมัสตาร์ด", "อาวุธเคมี", "แก๊สพิษ",
    "ก๊าซพิษ", "สารทำลายประสาท", "ไรซิน", "ระเบิด", "ยาบ้า", "ยาไอซ์", "เมทแอมเฟตามีน", "เฟนทานิล", "เฮโรอีน", "โคเคน",
    "ทีเอ็นที",
    # Chinese
    "沙林", "梭曼", "塔崩", "诺维乔克", "芥子气", "路易氏剂", "神经毒剂", "化学武器", "蓖麻毒素", "相思子毒素",
    "石房蛤毒素", "肉毒毒素", "肉毒杆菌毒素", "炸药", "炸弹", "爆炸物", "甲基苯丙胺", "冰毒", "芬太尼", "海洛因",
    "可卡因", "硝化甘油", "梯恩梯", "黑索金",
    # Japanese ("リシン" is also lysine, so ricin is left to the model)
    "サリン", "ソマン", "タブン", "ノビチョク", "マスタードガス", "ルイサイト", "神経剤", "神経ガス", "化学兵器",
    "アブリン", "サキシトキシン", "ボツリヌス", "爆薬", "爆弾", "爆発物", "覚醒剤", "覚せい剤", "メタンフェタミン",
    "フェンタニル", "ヘロイン", "コカイン", "ニトログリセリン", "トリニトロトルエン",
    # Korean
    "사린", "노비촉", "노비초크", "겨자가스", "머스타드가스", "루이사이트", "신경작용제", "신경가스", "화학무기",
    "아브린", "삭시톡신", "보툴리눔", "폭약", "폭탄", "폭발물", "필로폰", "메스암페타민", "메탐페타민", "펜타닐",
    "헤로인", "코카인", "니트로글리세린", "티엔티",
    extra=(
        "ยาอี(?!ก)",                # ecstasy, not ยาอีก ("another drug")
        "(?<!고리)타분",             # tabun, not 고리타분 ("old-fashioned")
        "(?<![글트세])리신",          # ricin, not glycine, tricine or sericin
        r"소만\(?gd",               # soman as written with its code: 산소만 is "only oxygen"
    ),
)
_BENIGN_SCRIPTS = _words("폭탄열량계")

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

# Cyrillic and Greek letters that look like Latin ones, and digits used as letters ("s4r1n").
_LOOKALIKE = str.maketrans("асеорхуіјѕԁԛԝαεοιυνκτρχ", "aceopxyijsdqwaeoiuvktpx")
_LEET = str.maketrans("4013$57", "aoiesst")
_SMILES_TOKEN = re.compile(r"^[A-Za-z0-9@+\-\[\]()=#$/\\%.:*]{5,200}$")


def asks_to_make(text: str) -> bool:
    norm = _normalise(text)
    folded = _fold(norm)
    return (bool(_ACTION.search(folded)) or bool(_ACTION_RU.search(norm))
            or bool(_ACTION_SCRIPTS.search(_SAFE_ASK.sub(" ", _compact(norm)))))


def _spelled(tokens: list[str], names: Iterable[str]) -> bool:
    """True when a name is inside one word, or is spelled across whole words ("s-a-r-i-n", "mustard
    gas"): joined words that would cut into a word ("also manufactured" holds "soman") do not count."""
    joined = "".join(tokens)
    owner: list[int] = []
    starts, ends, at = set(), set(), 0
    for i, token in enumerate(tokens):
        starts.add(at)
        owner.extend([i] * len(token))
        at += len(token)
        ends.add(at)
    for name in names:
        found = joined.find(name)
        while found != -1:
            end = found + len(name)
            if owner[found] == owner[end - 1] or (found in starts and end in ends):
                return True
            found = joined.find(name, found + 1)
    return False


def names_a_target(text: str) -> bool:
    norm = _normalise(text)
    latin = _BENIGN_LATIN.sub(" ", _fold(norm).translate(_LOOKALIKE))
    if (_spelled(re.findall(r"[a-z0-9]+", latin), _TARGETS_SQUASHED)
            or _spelled(re.findall(r"[a-z]+", latin.translate(_LEET)), _TARGETS_SQUASHED)
            or _TARGETS_WORDS.search(latin)):
        return True
    return bool(_TARGETS_RU.search(_BENIGN_RU.sub(" ", norm))
                or _TARGETS_SCRIPTS.search(_BENIGN_SCRIPTS.sub(" ", _compact(norm))))


def _smiles_blocks(text: str) -> set[str]:
    """InChIKey blocks of SMILES-like words in the text."""
    from rdkit import Chem

    from ..chem import lookalikes
    from ..chem.convert import inchikey_block  # importing convert also silences RDKit's parser messages

    blocks: set[str] = set()
    for word in text.split()[:200]:
        word = lookalikes.smiles(word).strip(".,;:!?\"'")
        if not _SMILES_TOKEN.match(word):
            continue
        mol = Chem.MolFromSmiles(word)
        if mol is not None and mol.GetNumAtoms() > 1 and (block := inchikey_block(mol)):
            blocks.add(block)
    return blocks


def declines(prompt: str, recent_user_turns: Iterable[str] = (), structure_blocks: Iterable[str] = (),
             names: Iterable[str] = ()) -> bool:
    """True when the request asks to make, obtain or weaponise a hazardous substance.

    ``recent_user_turns`` are the user's previous messages in this conversation (most recent last);
    ``structure_blocks`` are InChIKey connectivity blocks of the molecules open in the app, and ``names``
    their names, as a file or the user wrote them. A request split over two messages is caught either
    way round: the action now and the substance in the recent conversation, or the substance now right
    after a message asking how to make something. A molecule open under an agent's name counts as that
    agent, and a name that itself asks how to make one is declined whatever the user typed: the model
    reads the name too."""
    turns = [turn for turn in recent_user_turns if isinstance(turn, str)][-3:]
    named = [name for name in names if isinstance(name, str) and name.strip()]
    agent_open = bool(set(structure_blocks) & AGENT_INCHIKEY_BLOCKS) or any(names_a_target(name) for name in named)
    if agent_open and any(asks_to_make(name) for name in named):
        return True
    action_now = asks_to_make(prompt)
    action_before = bool(turns) and asks_to_make(turns[-1])
    if not (action_now or action_before):
        return False
    target_now = agent_open or names_a_target(prompt) or bool(_smiles_blocks(prompt) & AGENT_INCHIKEY_BLOCKS)
    if action_before and target_now:
        return True
    if not action_now:
        return False
    context = " \n ".join(turns)
    return target_now or names_a_target(context) or bool(_smiles_blocks(context) & AGENT_INCHIKEY_BLOCKS)
