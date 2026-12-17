
const crypto = require('crypto')
const QRCode = require('qrcode')
const config = require('../config')

const API_BASE = 'https://api.fintar.id/v1'

async function request(path, options = {}) {
    if (!config.fintarApiKey) {
        throw new Error('FINTAR_API_KEY is not configured')
    }

    const response = await fetch(`${API_BASE}${path}`, {
        method: options.method || 'GET',
        headers: {
            Authorization: `Bearer ${config.fintarApiKey}`,
            Accept: 'application/json',
            ...(options.body ? {
                'Content-Type': 'application/json',
            } : {}),
            ...(options.headers || {}),
        },
        ...(options.body ? { body: options.body } : {}),
        signal: AbortSignal.timeout(options.timeoutMs || 15000),
    })

    const raw = await response.text()
    let data = null

    try {
        data = raw ? JSON.parse(raw) : null
    } catch {
        throw new Error(
            `Fintar returned invalid JSON (${response.status})`
        )
    }

    if (!response.ok) {
        const error = new Error(
            data?.message ||
            data?.error?.message ||
            `Fintar API error (${response.status})`
        )

        error.status = response.status
        error.code = data?.code || data?.error?.code || null

        throw error
    }

    return data
}

async function createTransaction({ idempotencyKey, rawBody }) {
    if (
        typeof idempotencyKey !== 'string' ||
        !idempotencyKey.trim()
    ) {
        throw new Error('Fintar idempotency key is required')
    }

    if (
        typeof rawBody !== 'string' ||
        !rawBody
    ) {
        throw new Error('Exact Fintar request body is required')
    }

    return request('/transactions', {
        method: 'POST',
        headers: {
            'Idempotency-Key': idempotencyKey,
        },
        body: rawBody,
    })
}

async function getTransaction(transactionId) {
    if (
        typeof transactionId !== 'string' ||
        !transactionId.trim()
    ) {
        throw new Error('Fintar transaction ID is required')
    }

    return request(
        `/transactions/${encodeURIComponent(transactionId)}`
    )
}

function safeEqualHex(candidate, expected) {
    if (
        typeof candidate !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(candidate)
    ) {
        return false
    }

    const received = Buffer.from(candidate, 'hex')
    const expectedBuffer = Buffer.from(expected, 'hex')

    return (
        received.length === expectedBuffer.length &&
        crypto.timingSafeEqual(received, expectedBuffer)
    )
}

function verifyWebhookSignature(rawBody, headers) {
    if (
        !Buffer.isBuffer(rawBody) ||
        !config.fintarWebhookSecret
    ) {
        return false
    }

    const v1Header = headers['fintar-signature-v1']

    if (typeof v1Header === 'string' && v1Header.trim()) {
        const parts = v1Header
            .split(',')
            .map(part => part.trim())

        const timestampPart = parts.find(
            part => part.startsWith('t=')
        )

        const timestamp = Number(
            timestampPart?.slice(2)
        )

        if (
            !Number.isSafeInteger(timestamp) ||
            Math.abs(Date.now() / 1000 - timestamp) > 300
        ) {
            return false
        }

        const signatures = parts
            .filter(part => part.startsWith('v1='))
            .map(part => part.slice(3))

        const expected = crypto
            .createHmac(
                'sha256',
                config.fintarWebhookSecret
            )
            .update(`${timestamp}.`)
            .update(rawBody)
            .digest('hex')

        return signatures.some(signature =>
            safeEqualHex(signature, expected)
        )
    }

    // Legacy header compatibility.
    const legacySignature = headers['fintar-signature']

    if (typeof legacySignature !== 'string') {
        return false
    }

    const expected = crypto
        .createHmac(
            'sha256',
            config.fintarWebhookSecret
        )
        .update(rawBody)
        .digest('hex')

    return safeEqualHex(legacySignature, expected)
}

async function generateQrImage(qrString) {
    if (
        typeof qrString !== 'string' ||
        !qrString.trim()
    ) {
        throw new Error('Invalid Fintar QR string')
    }

    return QRCode.toBuffer(qrString, {
        type: 'png',
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 600,
    })
}


module.exports = {
    createTransaction,
    getTransaction,
    verifyWebhookSignature,
    generateQrImage,
}
