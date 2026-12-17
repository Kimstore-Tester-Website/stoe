
const express = require('express')
const fintar = require('../services/fintar')
const {
    processFintarWebhook,
} = require('../services/fintar_webhook')

const router = express.Router()

router.post('/', async (req, res) => {
    if (!Buffer.isBuffer(req.body)) {
        return res.status(400).json({
            error: 'Invalid webhook body',
        })
    }

    if (!fintar.verifyWebhookSignature(req.body, req.headers)) {
        console.warn('[FINTAR WEBHOOK] Invalid signature')

        return res.status(401).json({
            error: 'Invalid signature',
        })
    }

    let event

    try {
        event = JSON.parse(req.body.toString('utf8'))
    } catch {
        return res.status(400).json({
            error: 'Invalid JSON payload',
        })
    }

    if (
        !event ||
        typeof event.id !== 'string' ||
        !event.id.trim() ||
        typeof event.type !== 'string'
    ) {
        return res.status(400).json({
            error: 'Invalid event payload',
        })
    }

    try {
        const client = req.app.get('discordClient')     

        await processFintarWebhook(event, client)

        return res.status(200).json({
            received: true,
        })
    } catch (error) {
        console.error(
            `[FINTAR WEBHOOK] Processing failed for ${event.id}:`,
            error
        )

        return res.status(500).json({
            error: 'Webhook processing failed',
        })
    }
})

module.exports = router
