
const express = require('express')

const depositRoute = require('../routes/deposit')
const fintarWebhookRoute = require('../routes/fintar_webhook')
const hwidRoute = require('../routes/hwid')

function createServer(client) {
    const app = express()

    app.set('discordClient', client)

    app.use(
        '/api/fintar/webhook',
        express.raw({ type: 'application/json' })
    )

    app.use(express.json())

    app.use('/api/fintar/webhook', fintarWebhookRoute)
    app.use('/api', depositRoute)
    app.use('/api/hwid', hwidRoute)

    return app
}

module.exports = { createServer }
