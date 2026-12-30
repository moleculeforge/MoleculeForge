"""SMILES and formulas as people type and paste them, put into the Latin letters and plain signs that they are made of.

On a Russian keyboard "CCO" and "H2O" come out with letters that only look the same, an input method for Chinese or Japanese
gives signs of full width, and a word processor sets dashes. A reader that knows none of them does not say so: RDKit takes the
first letter of another script for the end of a SMILES, which makes ethane of ethanol, and in "H2SO4" with a Cyrillic O a search
for formulas finds H2S.
"""

from __future__ import annotations

import unicodedata

#: Letters of the Cyrillic and Greek alphabets that look like Latin ones, for a set of characters in a regular expression.
LETTERS = "АВСЕНІЈКМОРЅТУХасеһіјорѕух" "ΑΒΕΖΗΙΚΜΝΟΡΤΥΧο"
_LATIN = str.maketrans(LETTERS, "ABCEHIJKMOPSTYXacehijopsyx" "ABEZHIKMNOPTYXo")
#: Dashes and the minus sign, for which a hyphen stands, and characters that show nothing.
_SIGNS = {**dict.fromkeys((*range(0x2010, 0x2016), 0x2212), "-"), **dict.fromkeys((0x00AD, *range(0x200B, 0x2010), 0x2060, 0xFEFF))}


def latin(text: str) -> str:
    """A formula in Latin letters."""
    return text.translate(_LATIN)


def plain(text: str) -> str:
    """A text with digits, brackets and hyphens of the plain kind, and nothing in it that does not show."""
    return unicodedata.normalize("NFKC", text).translate(_SIGNS)


def smiles(text: str) -> str:
    """A SMILES in the characters it is made of, without quotation marks around it. What stands for none of them stays."""
    return latin(plain(text)).strip("\"'“”„‘’«»")
