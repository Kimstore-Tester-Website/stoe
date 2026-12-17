const { Client, GatewayIntentBits } = require('discord.js')

function createClient() {
    const client = new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.DirectMessages,
        ]
    })
    return client
}

module.exports = { createClient }
