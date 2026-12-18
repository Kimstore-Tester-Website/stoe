const test = require('node:test')
const assert = require('node:assert/strict')

const {
    LicenseError,
    normalizeLicenseIdentity,
    hasRequiredRole,
    calculateChangePrice,
} = require('../src/services/license')

const {
    validateEventPaymentStatus,
} = require('../src/services/fintar_webhook')

const {
    resolveLicenseQrisStatus,
} = require('../src/services/license_transfer_qris_dm_status')

test('License Identity accepts a lowercase SHA-256 digest', () => {
    const identity = 'a'.repeat(64)
    assert.equal(normalizeLicenseIdentity(identity), identity)
})

test('License Identity rejects malformed or non-canonical digests', () => {
    for (const value of ['abc', 'A'.repeat(64), 'g'.repeat(64), ' '.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
        assert.throws(
            () => normalizeLicenseIdentity(value),
            error => error instanceof LicenseError && error.code === 'INVALID_LICENSE_IDENTITY'
        )
    }
})

test('LICENSE Change price rounds 30 percent upward', () => {
    assert.equal(calculateChangePrice(101), 31)
    assert.equal(calculateChangePrice(100), 30)
})

test('LICENSE Change price rejects invalid original prices', () => {
    assert.throws(
        () => calculateChangePrice(0),
        error => error instanceof LicenseError && error.code === 'INVALID_ORIGINAL_PRICE'
    )
    assert.throws(() => calculateChangePrice(1.5), LicenseError)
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

test('LICENSE QRIS DM state resolves pending manual review distinctly', () => {
    assert.equal(
        resolveLicenseQrisStatus({
            paymentStatus: 'pending',
            applicationStatus: 'manual_review',
        }),
        'manual_review_pending'
    )
})

test('LICENSE QRIS DM state resolves paid and owner-reviewed requests', () => {
    assert.equal(
        resolveLicenseQrisStatus({
            paymentStatus: 'paid',
            applicationStatus: 'applied',
        }),
        'success'
    )

    assert.equal(
        resolveLicenseQrisStatus({
            paymentStatus: 'paid',
            applicationStatus: 'manual_review',
            manualReviewResolvedAt: new Date(),
        }),
        'resolved'
    )

    assert.equal(
        resolveLicenseQrisStatus({
            paymentStatus: 'paid',
            applicationStatus: 'manual_review',
            manualReviewResolvedAt: null,
        }),
        'manual_review'
    )
})
