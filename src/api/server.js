
const express = require('express')

const depositRoute = require('../routes/deposit')
const fintarWebhookRoute = require('../routes/fintar_webhook')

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

    return app
}

module.exports = { createServer }
