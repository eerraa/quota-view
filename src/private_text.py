"""메모와 별칭에 키나 토큰처럼 보이는 문구가 있는지 검사한다."""
import re

# private-text.mjs와 같은 ASCII 규칙이다. 사용자가 직접 적은 이메일과 메모의 줄바꿈은 허용한다.
_PRIVATE_TEXT = re.compile(
    r'[\x00-\x09\x0b-\x1f\x7f]|(?<![a-z0-9])(?:sk-[\w-]{8,}|qv_[\w-]{12,}|(?:org|proj|user)[-_][a-z0-9_-]{8,}(?![\w.+-]*@))',
    re.IGNORECASE | re.ASCII,
)


def contains_private_text(text):
    return _PRIVATE_TEXT.search(text) is not None


def memo(text):
    """A note typed in CPA or ECPA, for the local manager to offer. An email is fine: the user wrote it to tell accounts apart."""
    text = one_line(text)
    return text if text and not memo_issue(text) else None


def memo_issue(text):
    """Why a typed note cannot be offered, so the manager can say so instead of showing nothing."""
    text = one_line(text)
    return 'private' if contains_private_text(text) else 'long' if len(text) > 40 else None


def one_line(text):
    return re.sub(r'\s*[\r\n]+\s*', ' ', text.strip()) if isinstance(text, str) else ''
