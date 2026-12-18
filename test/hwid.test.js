const test = require('node:test')
const assert = require('node:assert/strict')

const {
    HwidError,
    normalizeHwid,
    hasRequiredRole,
    calculateChangePrice,
} = require('../src/services/hwid')

const {
    validateEventPaymentStatus,
} = require('../src/services/fintar_webhook')

const {
    resolveHwidQrisStatus,
} = require('../src/services/hwid_qris_dm_status')

test('HWID normalization trims and lowercases valid values', () => {
    assert.equal(normalizeHwid('  ABCD-1234  '), 'abcd-1234')
})

test('HWID normalization rejects invalid characters', () => {
    assert.throws(
        () => normalizeHwid('abcd_1234'),
        error => error instanceof HwidError && error.code === 'INVALID_HWID'
    )
})

test('HWID normalization enforces minimum and maximum lengths', () => {
    assert.throws(() => normalizeHwid('abc'), HwidError)
    assert.throws(() => normalizeHwid('a'.repeat(257)), HwidError)
})

test('HWID Change price rounds 30 percent upward', () => {
    assert.equal(calculateChangePrice(101), 31)
    assert.equal(calculateChangePrice(100), 30)
})

test('HWID Change price rejects invalid original prices', () => {
    assert.throws(
        () => calculateChangePrice(0),
        error => error instanceof HwidError && error.code === 'INVALID_ORIGINAL_PRICE'
    )
    assert.throws(() => calculateChangePrice(1.5), HwidError)
})

test('buyer role check accepts any configured buyer role', () => {
    const member = {
        roles: {
            cache: new Set(['role-b']),
        },
    }

    assert.equal(
        hasRequiredRole(member, { buyerRoleIds: ['role-a', 'role-b'] }),
        true
    )
})

test('buyer role check denies missing or empty role configuration', () => {
    const member = {
        roles: {
            cache: new Set(['role-a']),
        },
    }

    assert.equal(hasRequiredRole(member, { buyerRoleIds: [] }), false)
    assert.equal(hasRequiredRole(member, { buyerRoleIds: [' '] }), false)
    assert.equal(hasRequiredRole(null, { buyerRoleIds: ['role-a'] }), false)
})

test('Fintar paid event accepts succeeded and rejects terminal mismatch', () => {
    assert.doesNotThrow(() =>
        validateEventPaymentStatus('payment.paid', 'succeeded')
    )

    assert.throws(() =>
        validateEventPaymentStatus('payment.paid', 'expired')
    )
})

test('Fintar expired event accepts expired or canceled', () => {
    assert.doesNotThrow(() =>
        validateEventPaymentStatus('payment.expired', 'expired')
    )
    assert.doesNotThrow(() =>
        validateEventPaymentStatus('payment.expired', 'canceled')
    )
    assert.throws(() =>
        validateEventPaymentStatus('payment.expired', 'succeeded')
    )
})

test('Fintar event status validator allows omitted status', () => {
    assert.doesNotThrow(() =>
        validateEventPaymentStatus('payment.paid', null)
    )
})

test('HWID QRIS DM state resolves pending manual review distinctly', () => {
    assert.equal(
        resolveHwidQrisStatus({
            paymentStatus: 'pending',
            applicationStatus: 'manual_review',
        }),
        'manual_review_pending'
    )
})

test('HWID QRIS DM state resolves paid and owner-reviewed requests', () => {
    assert.equal(
        resolveHwidQrisStatus({
            paymentStatus: 'paid',
            applicationStatus: 'applied',
        }),
        'success'
    )

    assert.equal(
        resolveHwidQrisStatus({
            paymentStatus: 'paid',
            applicationStatus: 'manual_review',
            manualReviewResolvedAt: new Date(),
        }),
        'resolved'
    )

    assert.equal(
        resolveHwidQrisStatus({
            paymentStatus: 'paid',
            applicationStatus: 'manual_review',
            manualReviewResolvedAt: null,
        }),
        'manual_review'
    )
})
