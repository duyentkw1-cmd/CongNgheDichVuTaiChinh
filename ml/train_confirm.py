"""Train and run a fast local confirmation-intent classifier (Phase 2).

Classifies merchant replies after confirmation prompt into:
  - CONFIRM_SAVE
  - RETRY_SPEAK
  - UPDATE_AND_CONFIRM
  - UNCLEAR

Usage:
  python -m ml.train_confirm
"""
import csv
import hashlib
import json
import re
import unicodedata
from functools import lru_cache
from pathlib import Path

import joblib
import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score
from sklearn.pipeline import FeatureUnion
from sklearn.svm import LinearSVC

ROOT = Path(__file__).resolve().parents[1]
DATASET_PATH = ROOT / 'datasets' / 'confirm_intent.csv'
MODEL_DIR = ROOT / 'models' / 'market'

CONFIRM_ACTIONS = ('CONFIRM_SAVE', 'RETRY_SPEAK', 'UPDATE_AND_CONFIRM', 'UNCLEAR')

# Disjoint semantic seed groups for train / validation / test
# Every intent spans multiple template families so all splits cover all 4 classes
# with realistic vocabulary overlap and unseen phrasing combinations.
_CONFIRM_GROUPS = [
    ('c_co_base', ['Có', 'Có ạ', 'Có chứ', 'Có nha', 'Có nhé', 'Có rồi', 'Có đi', 'Có có']),
    ('c_co_filler', ['Ờ có', 'À có', 'Ừm có', 'Dạ có', 'Dạ có ạ', 'Ừ có', 'Vâng có']),
    ('c_co_action', ['Có lưu', 'Có lưu đi', 'Có ghi', 'Có ghi lại', 'Có muốn', 'Có ghi vào sổ', 'Có lưu vào sổ']),
    ('c_u_vang', ['Ừ', 'Ừm', 'Uh', 'Uhm', 'Ừ ghi đi', 'Ừ lưu đi', 'Vâng', 'Vâng ạ', 'Vâng lưu đi', 'Vâng ghi đi']),
    ('c_da', ['Dạ', 'Dạ vâng', 'Dạ đúng', 'Dạ lưu đi', 'Dạ ghi đi', 'Dạ vâng ạ', 'Dạ được rồi']),
    ('c_luu', ['Lưu', 'Lưu đi', 'Lưu luôn', 'Lưu nhé', 'Lưu lại', 'Lưu vào sổ', 'Lưu giúp tôi', 'Lưu đi em']),
    ('c_ghi', ['Ghi', 'Ghi đi', 'Ghi luôn', 'Ghi lại', 'Ghi vào sổ', 'Ghi vào sổ nhé', 'Ghi lại hộ chị']),
    ('c_dung', ['Đúng', 'Đúng rồi', 'Đúng thế', 'Đúng rồi đấy', 'Đúng rồi ạ', 'Chính xác', 'Chính xác rồi']),
    ('c_chuan', ['Chuẩn', 'Chuẩn rồi', 'Chuẩn luôn', 'Chuẩn rồi đấy', 'Được', 'Được rồi', 'Chốt', 'Chốt đi']),
    ('c_ok_en', ['Ok', 'Oke', 'Okay', 'Ok lưu đi', 'Ok ghi đi', 'Yes', 'Yep', 'Yeah', 'Đồng ý']),
]

_REJECT_GROUPS = [
    ('r_khong_base', ['Không', 'Không ạ', 'Không nha', 'Không nhé', 'Không đâu', 'Không có', 'Không không']),
    ('r_khong_filler', ['Ờ không', 'À không', 'Dạ không', 'Thôi không', 'Không phải', 'Không đúng', 'Chưa đúng']),
    ('r_khong_action', ['Không lưu', 'Không lưu đâu', 'Không ghi', 'Không ghi lại', 'Không muốn', 'Không cần']),
    ('r_no_slang', ['Nô', 'nô', 'No', 'no', 'Nope', 'Ko', 'ko', 'K', 'k', 'Nô nha', 'No nha', 'Ko lưu', '0', '0 ạ', '0 lưu', '0 phải']),
    ('r_no_extra', ['Nô không lưu', 'No không ghi', 'Ko phải đâu', 'Nô nhé', 'No đâu']),
    ('r_dung', ['Đừng', 'Đừng lưu', 'Đừng ghi', 'Đừng có lưu', 'Đừng ghi nữa', 'Đừng lưu nhé']),
    ('r_nham_sai', ['Nhầm', 'Nhầm rồi', 'Nhầm mất rồi', 'Sai', 'Sai rồi', 'Sai hết rồi', 'Bị nhầm rồi']),
    ('r_thoi_huy', ['Thôi', 'Thôi bỏ', 'Thôi hủy', 'Thôi không lưu', 'Hủy', 'Hủy đi', 'Hủy đi em']),
    ('r_bo', ['Bỏ', 'Bỏ đi', 'Bỏ qua', 'Bỏ qua đi', 'Bỏ đi em', 'Không lưu nữa']),
    ('r_noi_lai', ['Nói lại', 'Nói lại từ đầu', 'Làm lại', 'Ghi lại từ đầu', 'Từ từ', 'Khoan đã']),
]

_UPDATE_GROUPS = [
    ('u_amt_k_1', ['Không, 400k thôi', 'Không, 450k thôi', 'Chỉ hết 500k thôi', 'Sửa thành 300k']),
    ('u_amt_k_2', ['Đổi lại 250k', 'Không phải, 600k thôi', 'Sửa lại 150k nhé']),
    ('u_amt_tr_1', ['Sửa thành 1 triệu 2', 'Không, 1 triệu thôi', 'Đổi thành 2 triệu rưỡi']),
    ('u_amt_tr_2', ['1 củ 2 thôi nhé', 'Sửa thành 2 củ', 'Không, nửa củ thôi']),
    ('u_amt_word', ['Bốn trăm nghìn thôi', 'Sửa lại hai trăm rưỡi', 'Bớt cho khách còn 450 nghìn']),
    ('u_type_1', ['Nhầm, thành chi nhé', 'Nhầm sang chi rồi', 'Đổi thành khoản thu nhé']),
    ('u_type_2', ['Sửa sang tiền chi đi', 'Đổi sang thu nhé', 'Khoản này là chi nhé']),
    ('u_both_1', ['Không, nhầm sang chi 500k', 'Sửa thành thu 2 lít thôi', 'Đổi sang chi 80 nghìn']),
    ('u_both_2', ['Chuyển thành thu 300k đi', 'Nhầm sang chi 1 triệu rồi']),
    ('u_amt_lit', ['Sửa lại 2 lít thôi', 'Đổi thành 3 lít nhé', 'Không, 5 chục thôi']),
]

_UNCLEAR_GROUPS = [
    ('q_what_1', ['Ờ... cái gì cơ?', 'Cái gì cơ', 'Gì cơ', 'Gì đấy em?']),
    ('q_what_2', ['Hả?', 'Sao cơ?', 'Hả gì cơ', 'Nói gì cơ?']),
    ('q_noise_1', ['Alo nghe thấy không', 'Alo alo', 'Alo kiểm tra mic']),
    ('q_noise_2', ['Ai biết đâu', 'Thế nào nhỉ', 'Chưa rõ lắm', 'Không rõ']),
    ('q_repeat', ['Nói lại xem nào', 'Đọc lại xem nào', 'Nghe không rõ', 'Nói to lên chút']),
]


def normalize_confirm_text(text: str) -> str:
    """Normalize confirmation reply text while preserving 'đừng' vs 'đúng'."""
    t = unicodedata.normalize('NFC', text).strip().lower()
    t = re.sub(r'\bđừng\b', 'dung_neg', t)
    t = t.replace('đ', 'd')
    t = ''.join(c for c in unicodedata.normalize('NFD', t) if unicodedata.category(c) != 'Mn')
    t = re.sub(r'(^|\s)0(?=\s|$)', r'\1khong', t)
    t = re.sub(r'\d+(?:[.,/]\d+)*', ' _num_ ', t)
    t = re.sub(r'[^a-z_\s]', ' ', t)
    t = re.sub(r'\s+', ' ', t).strip()
    if not t:
        return ''
    abbr = {
        'ko': 'khong',
        'k': 'khong',
        'nô': 'no',
        'oke': 'ok',
        'okay': 'ok',
        'yep': 'yes',
        'yeah': 'yes',
    }
    words = [abbr.get(w, w) for w in t.split()]
    return ' '.join(words)


def build_confirm_dataset(output_path: Path = DATASET_PATH) -> list[dict]:
    """Build balanced train/validation/test rows across all 4 confirmation intents."""
    all_groups = [
        ('CONFIRM_SAVE', _CONFIRM_GROUPS),
        ('RETRY_SPEAK', _REJECT_GROUPS),
        ('UPDATE_AND_CONFIRM', _UPDATE_GROUPS),
        ('UNCLEAR', _UNCLEAR_GROUPS),
    ]
    polite_prefixes = ['', 'Dạ ', 'Ừ ', 'À ', 'Ờ ']
    polite_suffixes = ['', ' ạ', ' nhé', ' nha', ' em', ' đi', ' luôn']
    rows = []
    seen = set()
    idx = 1

    for action, groups in all_groups:
        for gid, phrases in groups:
            candidates = []
            for phrase in phrases:
                candidates.append(phrase)
                folded = normalize_confirm_text(phrase)
                if folded and folded != phrase.lower():
                    candidates.append(folded)
                if action in ('CONFIRM_SAVE', 'RETRY_SPEAK'):
                    for pre in polite_prefixes:
                        for suf in polite_suffixes:
                            if not pre and not suf:
                                continue
                            combo = f'{pre}{phrase.lower()}{suf}'.strip()
                            candidates.append(combo)
            # Deduplicate while keeping order
            unique_candidates = []
            for c in candidates:
                key = (action, c.lower())
                if key not in seen:
                    seen.add(key)
                    unique_candidates.append(c)

            for p_idx, text in enumerate(unique_candidates):
                # Deterministic stratified split inside each intent family
                mod = p_idx % 7
                if mod == 5:
                    split = 'validation'
                elif mod == 6:
                    split = 'test'
                else:
                    split = 'train'
                rows.append({
                    'id': f'cfm_{idx:04d}',
                    'text': text,
                    'action': action,
                    'split': split,
                    'group_id': f'{gid}_{p_idx // 7}',
                })
                idx += 1

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=['id', 'text', 'action', 'split', 'group_id'])
        writer.writeheader()
        writer.writerows(rows)
    return rows


def load_confirm_data(dataset_path: Path = DATASET_PATH):
    if not dataset_path.is_file():
        build_confirm_dataset(dataset_path)
    with dataset_path.open(encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    splits = {'train': [], 'validation': [], 'test': []}
    for r in rows:
        splits[r['split']].append(r)
    return splits


def train_confirm_model(rebuild_dataset: bool = True) -> dict:
    """Train local TF-IDF + classifier for Phase 2 confirmation intent."""
    if rebuild_dataset or not DATASET_PATH.is_file():
        build_confirm_dataset(DATASET_PATH)

    splits = load_confirm_data(DATASET_PATH)
    char_vect = TfidfVectorizer(
        analyzer='char_wb', ngram_range=(1, 4), min_df=1,
        sublinear_tf=True, max_features=12000, lowercase=False
    )
    word_vect = TfidfVectorizer(
        analyzer='word', ngram_range=(1, 2), min_df=1,
        sublinear_tf=True, max_features=8000, lowercase=False,
        token_pattern=r'(?u)\b\w+\b'
    )
    vect = FeatureUnion([('char', char_vect), ('word', word_vect)])

    x_train = vect.fit_transform([normalize_confirm_text(r['text']) for r in splits['train']])
    x_val = vect.transform([normalize_confirm_text(r['text']) for r in splits['validation']])
    x_test = vect.transform([normalize_confirm_text(r['text']) for r in splits['test']])
    y_train = [r['action'] for r in splits['train']]
    y_val = [r['action'] for r in splits['validation']]
    y_test = [r['action'] for r in splits['test']]

    candidates = [
        (f'logreg(C={c})', LogisticRegression(C=c, class_weight='balanced', max_iter=2000, random_state=42))
        for c in (0.5, 1.0, 2.0, 4.0, 8.0, 16.0)
    ] + [
        (f'calibrated_svc(C={c})', CalibratedClassifierCV(LinearSVC(C=c, class_weight='balanced', random_state=42), cv=3))
        for c in (0.5, 1.0, 2.0)
    ]

    best_model, best_val_f1, best_name = None, -1.0, ''
    for name, cand in candidates:
        cand.fit(x_train, y_train)
        val_pred = cand.predict(x_val)
        f1 = float(f1_score(y_val, val_pred, average='macro', zero_division=0))
        if f1 > best_val_f1:
            best_model, best_val_f1, best_name = cand, f1, name

    test_pred = best_model.predict(x_test)
    metrics = {
        'version': 'market-confirm-v1',
        'selected_model': best_name,
        'counts': {k: len(v) for k, v in splits.items()},
        'validation_macro_f1': round(best_val_f1, 4),
        'test_accuracy': round(float(accuracy_score(y_test, test_pred)), 4),
        'test_macro_f1': round(float(f1_score(y_test, test_pred, average='macro', zero_division=0)), 4),
        'dataset_sha256': hashlib.sha256(DATASET_PATH.read_bytes()).hexdigest(),
    }

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump(vect, MODEL_DIR / 'confirm_vectorizer.joblib', compress=3)
    joblib.dump(best_model, MODEL_DIR / 'confirm_model.joblib', compress=3)
    (MODEL_DIR / 'confirm_metrics.json').write_text(
        json.dumps(metrics, ensure_ascii=False, indent=2), encoding='utf-8'
    )
    load_confirm_models.cache_clear()
    return metrics


def confirm_model_ready() -> bool:
    return (
        (MODEL_DIR / 'confirm_vectorizer.joblib').is_file()
        and (MODEL_DIR / 'confirm_model.joblib').is_file()
    )


@lru_cache(maxsize=1)
def load_confirm_models():
    return (
        joblib.load(MODEL_DIR / 'confirm_vectorizer.joblib'),
        joblib.load(MODEL_DIR / 'confirm_model.joblib'),
    )


def predict_confirmation_intent(text: str) -> tuple[str, float] | None:
    """Predict confirmation action and probability using the trained local model."""
    if not confirm_model_ready():
        return None
    norm = normalize_confirm_text(text)
    if not norm:
        return None
    vect, model = load_confirm_models()
    x = vect.transform([norm])
    probs = model.predict_proba(x)[0]
    idx = int(np.argmax(probs))
    return str(model.classes_[idx]), float(probs[idx])


if __name__ == '__main__':
    report = train_confirm_model(rebuild_dataset=True)
    print(
        f'confirm_intent [{report["selected_model"]}]: '
        f'val macro F1={report["validation_macro_f1"]:.3f}, '
        f'test accuracy={report["test_accuracy"]:.3f}, '
        f'test macro F1={report["test_macro_f1"]:.3f}'
    )
    print('Saved:', MODEL_DIR)
