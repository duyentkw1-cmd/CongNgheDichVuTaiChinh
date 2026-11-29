"""Quản lý công nợ: phải thu (khách nợ mình) và phải trả (mình nợ nhà cung cấp).

File này tự đăng ký 2 bảng mới (debts, debt_payments) vào Base nên init_db()
sẽ tự tạo bảng khi khởi động. Không cần sửa db.py.
"""
import uuid
from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Numeric, String, select
from sqlalchemy.orm import Mapped, Session, mapped_column

from .db import Base, Transaction, now, today

DUE_SOON_DAYS = 3  # còn <= 3 ngày là "sắp đến hạn"


class Debt(Base):
    __tablename__ = 'debts'
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    household_id: Mapped[str] = mapped_column(ForeignKey('households.id'), index=True)
    kind: Mapped[str] = mapped_column(String(12))  # receivable | payable
    partner: Mapped[str] = mapped_column(String(100))
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True, default=None)
    amount: Mapped[int] = mapped_column(Numeric(16, 0))
    paid: Mapped[int] = mapped_column(Numeric(16, 0), default=0)
    issue_date: Mapped[date] = mapped_column(Date)
    due_date: Mapped[date] = mapped_column(Date, index=True)
    note: Mapped[str] = mapped_column(String(300), default='')
    deleted: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=now)


class DebtPayment(Base):
    __tablename__ = 'debt_payments'
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    household_id: Mapped[str] = mapped_column(String(36), index=True)
    debt_id: Mapped[str] = mapped_column(ForeignKey('debts.id'), index=True)
    amount: Mapped[int] = mapped_column(Numeric(16, 0))
    paid_on: Mapped[date] = mapped_column(Date)
    method: Mapped[str] = mapped_column(String(20), default='cash')
    note: Mapped[str] = mapped_column(String(300), default='')
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)


class DebtInput(BaseModel):
    kind: Literal['receivable', 'payable']
    partner: str = Field(min_length=1, max_length=100)
    phone: str | None = Field(default=None, max_length=20)
    amount: int = Field(gt=0, le=1000000000000, strict=True)
    issue_date: date
    due_date: date
    note: str = Field(default='', max_length=300)

    @model_validator(mode='after')
    def check_fields(self):
        self.partner = self.partner.strip()
        if not self.partner:
            raise ValueError('Vui lòng nhập tên khách hàng / nhà cung cấp.')
        if self.phone is not None:
            self.phone = self.phone.strip() or None
        if self.issue_date > today():
            raise ValueError('Ngày phát sinh không được nằm trong tương lai.')
        if self.due_date < self.issue_date:
            raise ValueError('Hạn thanh toán không được trước ngày phát sinh.')
        return self


class PaymentInput(BaseModel):
    amount: int = Field(gt=0, le=1000000000000, strict=True)
    paid_on: date | None = None
    method: Literal['cash', 'transfer'] = 'cash'
    note: str = Field(default='', max_length=300)
    record_in_ledger: bool = True  # tự ghi 1 khoản thu/chi vào sổ giao dịch


def status_of(remaining, days_left):
    if remaining <= 0:
        return 'paid'
    if days_left < 0:
        return 'overdue'
    if days_left <= DUE_SOON_DAYS:
        return 'due_soon'
    return 'open'


def serialize(d, payments=(), ref=None):
    ref = ref or today()
    amount, paid = int(d.amount), int(d.paid or 0)
    remaining = amount - paid
    days_left = (d.due_date - ref).days
    return {
        'id': d.id, 'kind': d.kind, 'partner': d.partner, 'phone': d.phone,
        'amount': amount, 'paid': paid, 'remaining': remaining,
        'issue_date': d.issue_date.isoformat(), 'due_date': d.due_date.isoformat(),
        'days_left': days_left, 'status': status_of(remaining, days_left), 'note': d.note or '',
        'payments': [{'id': p.id, 'amount': int(p.amount), 'date': p.paid_on.isoformat(),
                      'method': p.method, 'note': p.note or ''}
                     for p in sorted(payments, key=lambda p: (p.paid_on, p.created_at), reverse=True)],
    }


def build_router(current_user, db_session, audit):
    r = APIRouter(prefix='/api/debts', tags=['debts'])

    def find(db: Session, user, did):
        row = db.scalar(select(Debt).where(Debt.id == did, Debt.household_id == user.household_id,
                                           Debt.deleted.is_(False)))
        if row is None:
            raise HTTPException(404, 'Không tìm thấy khoản công nợ.')
        return row

    def load_all(db: Session, user):
        debts = db.scalars(select(Debt).where(Debt.household_id == user.household_id,
                                              Debt.deleted.is_(False)).order_by(Debt.due_date)).all()
        pays = db.scalars(select(DebtPayment).where(DebtPayment.household_id == user.household_id)).all()
        grouped = {}
        for p in pays:
            grouped.setdefault(p.debt_id, []).append(p)
        ref = today()
        return [serialize(d, grouped.get(d.id, ()), ref) for d in debts]

    @r.get('')
    def list_debts(user=Depends(current_user), db: Session = Depends(db_session)):
        items = load_all(db, user)
        open_items = [x for x in items if x['remaining'] > 0]

        def total(kind, only_overdue=False):
            return sum(x['remaining'] for x in open_items
                       if x['kind'] == kind and (not only_overdue or x['status'] == 'overdue'))
        summary = {
            'receivable': total('receivable'), 'payable': total('payable'),
            'receivable_overdue': total('receivable', True), 'payable_overdue': total('payable', True),
            'alert_count': sum(1 for x in open_items if x['status'] in ('overdue', 'due_soon')),
        }
        return {'debts': items, 'summary': summary}

    @r.get('/reminders')
    def reminders(days: int = Query(DUE_SOON_DAYS, ge=0, le=60),
                  user=Depends(current_user), db: Session = Depends(db_session)):
        items = [x for x in load_all(db, user) if x['remaining'] > 0 and x['days_left'] <= days]
        overdue = [x for x in items if x['days_left'] < 0]
        upcoming = [x for x in items if x['days_left'] >= 0]
        return {'count': len(items), 'overdue': overdue, 'upcoming': upcoming}

    @r.post('')
    def create_debt(body: DebtInput, user=Depends(current_user), db: Session = Depends(db_session)):
        row = Debt(id=str(uuid.uuid4()), household_id=user.household_id, paid=0, **body.model_dump())
        db.add(row)
        audit(db, user, 'debt_create', detail=f'{row.kind}/{row.partner}/{row.amount}')
        db.commit()
        return serialize(row)

    @r.put('/{did}')
    def edit_debt(did: str, body: DebtInput, user=Depends(current_user), db: Session = Depends(db_session)):
        row = find(db, user, did)
        if body.amount < int(row.paid or 0):
            raise HTTPException(422, 'Số tiền không được nhỏ hơn số đã thanh toán.')
        for k, v in body.model_dump().items():
            setattr(row, k, v)
        row.updated_at = now()
        audit(db, user, 'debt_edit', detail=f'{row.id}/{row.partner}')
        db.commit()
        pays = db.scalars(select(DebtPayment).where(DebtPayment.debt_id == did)).all()
        return serialize(row, pays)

    @r.delete('/{did}')
    def delete_debt(did: str, user=Depends(current_user), db: Session = Depends(db_session)):
        row = find(db, user, did)
        row.deleted = True
        row.updated_at = now()
        audit(db, user, 'debt_delete', detail=f'{row.id}/{row.partner}')
        db.commit()
        return {'ok': True}

    @r.post('/{did}/payments')
    def add_payment(did: str, body: PaymentInput, user=Depends(current_user),
                    db: Session = Depends(db_session)):
        row = find(db, user, did)
        remaining = int(row.amount) - int(row.paid or 0)
        pay_date = body.paid_on or today()
        if pay_date > today():
            raise HTTPException(422, 'Ngày thanh toán không được nằm trong tương lai.')
        if body.amount > remaining:
            raise HTTPException(422, 'Số tiền vượt quá số còn lại của khoản công nợ.')
        pid = str(uuid.uuid4())
        db.add(DebtPayment(id=pid, household_id=user.household_id, debt_id=did, amount=body.amount,
                           paid_on=pay_date, method=body.method, note=body.note.strip()))
        row.paid = int(row.paid or 0) + body.amount
        row.updated_at = now()
        if body.record_in_ledger:
            income = row.kind == 'receivable'
            desc = (f'Thu nợ từ {row.partner}' if income else f'Trả nợ nhà cung cấp {row.partner}')[:300]
            db.add(Transaction(id=str(uuid.uuid4()), household_id=user.household_id,
                               request_id='debt-' + pid, kind='income' if income else 'expense',
                               amount=body.amount, description=desc,
                               category='sales' if income else 'materials', date=pay_date,
                               payment=body.method, scope='business', source='manual',
                               raw_text='Tạo tự động từ mục Công nợ.'))
        audit(db, user, 'debt_payment', detail=f'{did}/{body.amount}')
        db.commit()
        pays = db.scalars(select(DebtPayment).where(DebtPayment.debt_id == did)).all()
        return serialize(row, pays)

    @r.delete('/{did}/payments/{pid}')
    def delete_payment(did: str, pid: str, user=Depends(current_user), db: Session = Depends(db_session)):
        row = find(db, user, did)
        pay = db.scalar(select(DebtPayment).where(DebtPayment.id == pid, DebtPayment.debt_id == did,
                                                  DebtPayment.household_id == user.household_id))
        if pay is None:
            raise HTTPException(404, 'Không tìm thấy lần thanh toán.')
        row.paid = max(0, int(row.paid or 0) - int(pay.amount))
        row.updated_at = now()
        linked = db.scalar(select(Transaction).where(Transaction.household_id == user.household_id,
                                                     Transaction.request_id == 'debt-' + pid))
        if linked:
            linked.deleted = True
            linked.updated_at = now()
        db.delete(pay)
        audit(db, user, 'debt_payment_delete', detail=f'{did}/{pid}')
        db.commit()
        pays = db.scalars(select(DebtPayment).where(DebtPayment.debt_id == did)).all()
        return serialize(row, pays)

    return r
