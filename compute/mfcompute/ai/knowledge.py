"""Curated local knowledge base with BM25 retrieval (data/knowledge/*.md; no network, no embeddings).

The notes are in English. A question names what it is about in the language it is written in, so ``TOPICS`` says what that is
called in each of the twelve, and the search looks for the English words of every topic the question names.
"""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache

from .. import paths

TOKEN = re.compile(r"[a-zA-Z][a-zA-Z0-9+-]*|\d+(?:\.\d+)?")

#: What the notes are about, and the words a question uses for it in each of the twelve languages. The notes are in English and
#: are looked up by their words, so a question in Thai, Chinese, Japanese, Korean or Russian found none of them at all, and one in
#: Spanish or German only by chance. Every phrase stands for the words it begins ("aromat": aromático, aromaticidad).
TOPICS: tuple[tuple[str, str], ...] = (
    ("vsepr geometry shape lone pairs angles", r"vsepr|rpecv|geometr[íi]a (?:molecular|del?)|forma de la mol|g[ée]om[ée]trie|molek[üu]l(?:geometrie|form|gestalt)|geometria (?:molecular|d[ao])"
     r"|(?:геометри|строени|форм)\w* молекул|(?:hình học|dạng) phân tử|geometri molekul|bentuk molekul|(?:รูปร่าง|เรขาคณิต)(?:ของ)?โมเลกุล|分子(?:构型|構型|形状|の形)|분자 ?(?:구조|모양)"),
    ("hybridization orbitals sp3 planar", r"hybrid|híbrid|hibrid|гибридизац|lai hóa|ไฮบริ|การผสม(?:ของ)?ออร์บิทัล|杂化|混成|혼성"),
    ("octet rule valence electrons formal charge", r"octet|octeto|oktett|октет|bát tử|ออกเตต|八隅|八偶|オクテット|옥텟|valen[cszd]|валентност|hóa trị|เวเลนซ์|价(?:电子|层)|原子価|원자가"),
    ("aromaticity aromatic ring huckel conjugated", r"arom[aá]t|арома|thơm|อะโรมา|อะโรแมติก|แอโรมาติก|芳香|방향족"),
    ("typical bond lengths order", r"bond (?:length|order)|longitud\w* de(?:l)? enlace|orden de enlace|longueur\w* d(?:e|es) (?:la )?liaison|bindungs(?:l[äa]nge|ordnung)|comprimento\w* d[aeo]s? liga"
     r"|дли(?:на|ны|ну|не) связ|порядок связ|độ dài liên kết|panjang ikatan|ความยาวพันธะ|键长|键级|結合(?:長|距離|次数)|결합 ?(?:길이|차수)"),
    ("drug-likeness lipinski veber qed rule of five", r"lipinski|липинск|ลิพินสกี|ลิปินสกี|利宾斯基|リピンスキー|리핀스키|rule of five|regla de (?:los )?cinco|règle de cinq|f[üu]nfer-regel|regra dos cinco"
     r"|правил\w* пяти|quy tắc năm|aturan lima|กฎข้อห้า|五规则|五原則|5의 ?법칙|drug-?lik|farmacológic|arzneimittel|类药|医薬品らし|약물 ?유사"),
    ("logp tpsa partition coefficient polar surface area", r"(?<![a-z])[acmx]?log ?p(?![a-z])|tpsa|coeficiente de reparto|coefficient de partage|verteilungskoeffizient|коэффициент распределения|hệ số phân bố|koefisien partisi|ค่าสัมประสิทธิ์การแบ่ง"
     r"|分配系数|分配係数|분배 ?계수|polar surface area|superficie polar|surface polaire|polare oberfl|área de superfície polar|полярн\w+ поверхност|diện tích bề mặt phân cực|luas permukaan polar|พื้นที่ผิวมีขั้ว|极性表面积|極性表面積|극성 ?표면적"),
    ("pka acid dissociation constant", r"(?<![a-zа-я])(?:pk[abs]s?|пка|рка)(?![a-zа-я])|константа (?:кислотност|диссоциац|кислоты)|constante de acidez|constante d.acidit[ée]|s[äa]urekonstante|hằng số (?:phân li|axit)|tetapan asam|ค่าคงที่การแตกตัว|酸度系数|电离常数|酸解離|산 ?해리"),
    ("homo lumo frontier orbitals gap", r"(?<![a-z])(?:homo|lumo)(?![a-z])|frontier orbital|orbital(?:es)? frontera|orbitales? frontières?|grenzorbital|orbitais? de fronteira|граничн\w+ орбитал|obitan biên|orbital batas"
     r"|ออร์บิทัล(?:ชาย)?ขอบ|前线轨道|前線軌道|경계 ?오비탈|band ?gap|brecha|écart énergétique|energielücke|запрещённ\w+ зон|khe năng lượng|celah energi|ช่องว่างพลังงาน|能隙|エネルギーギャップ|밴드 ?갭"),
    ("dipole moment polarizability debye", r"dip[oô]l|дипольн|lưỡng cực|ขั้วคู่|偶极|双極子|쌍극자|polari[sz]a[bv]|polarisierbark|поляризуем|độ phân cực|สภาพมีขั้วได้|极化率|分極率|분극률|debye|дебай|เดอบาย|德拜|デバイ|디바이"),
    ("methods mmff94 uff gfn2-xtb pm7 b3lyp dft accuracy", r"mmff|(?<![a-z])uff(?![a-z])|xtb|pm7|b3lyp|dft|m[ée]todo de c[áa]lculo|m[ée]thode de calcul|rechenmethode|метод\w* расч[её]т|phương pháp tính"
     r"|metode perhitungan|วิธีการคำนวณ|计算方法|計算方法|계산 ?방법|force field|campo de for[cç]a|campo de fuerza|champ de forces|kraftfeld|силов\w+ пол|trường lực|medan gaya|สนามแรง|力场|力場|(?:힘|역) ?장"),
    ("thermochemistry entropy enthalpy gibbs zero-point", r"thermochem|termoqu[íi]m|thermochim|thermochem|термохим|nhiệt hóa|termokimia|อุณหเคมี|热化学|熱化学|열화학|entrop|энтропи|entropia|エントロピ|엔트로피|เอนโทรปี|熵"
     r"|gibbs|гиббс|กิบส์|吉布斯|ギブズ|깁스|zero-?point|punto cero|point zéro|nullpunkt|нулев\w+ (?:колебан|энерги)|điểm không|titik nol|จุดศูนย์|零点|ゼロ点|영점"),
    ("infrared spectra ir frequencies stretch", r"infrared|infrarroj|infrarouge|infrarot|infravermelh|инфракрасн|hồng ngoại|inframerah|อินฟราเรด|红外|赤外|적외선|(?<![а-я])ик-|vibrational|vibracion|vibra(?:tion|ç)"
     r"|schwingung|колебатель|частот\w+ колебан|dao động|getaran|การสั่น|振动|振動|진동"),
    ("molecular dynamics thermostat temperature trajectory", r"molecular dynamics|din[áa]mica molecular|dynamique mol[ée]culaire|molekulardynamik|dinâmica molecular|молекулярн\w+ динамик|động lực học phân tử"
     r"|dinamika molekul|พลวัตโมเลกุล|分子动力学|分子動力学|분자 ?동역학|thermostat|termostato|thermostat|термостат|bộ điều nhiệt|termostat|เทอร์โมสตัท|恒温器|サーモスタット|온도 ?조절"),
    ("docking ligand receptor binding score", r"docking|acoplamiento molecular|amarrage|andocken|docagem|докинг|gắn kết phân tử|penambatan|(?:การเชื่อมต่อโมเลกุล|ด็อกกิ้ง)|分子对接|ドッキング|도킹|receptor|récepteur|rezeptor|рецептор"
     r"|thụ thể|reseptor|ตัวรับ|受体|受容体|수용체|ligand|ligando|лиганд|phối tử|ligan|ลิแกนด์|配体|配位子|리간드"),
    ("building molecules canvas atom bond toolbar", r"build\w* (?:a )?molecul|dibujar|construir (?:una )?mol|dessiner|zeichnen|molek[üu]l bauen|desenhar|построить молекул|рисовать молекул|vẽ phân tử|menggambar molekul"
     r"|วาดโมเลกุล|สร้างโมเลกุล|画分子|绘制分子|分子を描|분자 ?그리|분자 ?만들"),
    ("repair optimisation hydrogens coordinates", r"(?<![a-z])(?:repair|r[ée]par[aeio])|исправ|восстанов|sửa chữa|perbaiki|ซ่อมแซม|修复|修復|수리|복구|optimi[sz]|optimier|оптимизац|tối ưu|optimasi|ปรับให้เหมาะ|优化|最適化|최적화"),
    ("simulation properties view", r"simulat|simulaci|simulation|simulação|симуляц|моделирован|mô phỏng|simulasi|จำลอง|模拟|シミュレーション|시뮬레이션"),
)
STOP = {"the", "a", "an", "of", "and", "or", "is", "are", "to", "in", "for", "on", "with", "as", "by", "at", "be", "it",
        "this", "that", "what", "how", "why", "which", "does", "do", "can", "i", "my", "me", "you"}


@dataclass(frozen=True)
class Passage:
    id: str
    title: str
    source: str
    text: str


def _tokens(text: str) -> list[str]:
    return [t for t in (m.group(0).lower() for m in TOKEN.finditer(text)) if t not in STOP]


@lru_cache(maxsize=1)
def passages() -> list[Passage]:
    out: list[Passage] = []
    for path in sorted((paths.data_dir() / "knowledge").glob("*.md")):
        title, source = "", ""
        body: list[str] = []
        for line in [*path.read_text(encoding="utf-8").splitlines(), "# end"]:
            if line.startswith("# "):
                if title and body:
                    out.append(Passage(f"{path.stem}#{len(out)}", title, source, " ".join(body).strip()))
                title, source, body = line[2:].strip(), "", []
            elif line.startswith("source:"):
                source = line.split(":", 1)[1].strip()
            elif line.strip():
                body.append(line.strip())
    return out


@lru_cache(maxsize=1)
def _index() -> tuple[list[list[str]], dict[str, int], float]:
    docs = [_tokens(p.title + " " + p.text) for p in passages()]
    df: dict[str, int] = {}
    for doc in docs:
        for term in set(doc):
            df[term] = df.get(term, 0) + 1
    avg = sum(len(d) for d in docs) / max(1, len(docs))
    return docs, df, avg


@lru_cache(maxsize=1)
def _phrases() -> list[tuple[list[str], re.Pattern[str]]]:
    # NFKC makes two characters of the Thai letter in "จำลอง" (to simulate), here as in the question.
    return [(_tokens(topic), re.compile(unicodedata.normalize("NFKC", words))) for topic, words in TOPICS]


def _asked_about(query: str) -> list[str]:
    """The English words for what a question names in its own language."""
    text = unicodedata.normalize("NFKC", query).casefold()
    return [word for topic, words in _phrases() if words.search(text) for word in topic]


def search(query: str, k: int = 3, k1: float = 1.4, b: float = 0.75) -> list[Passage]:
    docs, df, avg = _index()
    terms = _tokens(query) + _asked_about(query)
    n = len(docs)
    scored: list[tuple[float, Passage]] = []
    for passage, doc in zip(passages(), docs, strict=True):
        score = 0.0
        for term in terms:
            tf = doc.count(term)
            if not tf:
                continue
            idf = math.log(1 + (n - df[term] + 0.5) / (df[term] + 0.5))
            score += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * len(doc) / avg))
        if score > 0:
            scored.append((score, passage))
    scored.sort(key=lambda x: -x[0])
    return [p for _, p in scored[:k]]
