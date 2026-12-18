require('./env').loadEnv()

module.exports = {
    token: process.env.DISCORD_TOKEN,

    mongoUri: process.env.MONGO_URI,

    depositSecret: process.env.DEPOSIT_SECRET,
    depositPort: process.env.DEPOSIT_PORT || 3000,

    depositWorld: String(process.env.DEPOSIT_WORLD || '').trim(),

    ownerRoleId: process.env.OWNER_ROLE_ID,
    licenseIdentityBuyerPanelChannelId: String(process.env.LICENSE_BUYER_PANEL_CHANNEL_ID || '').trim(),

    backupUserIds: process.env.BACKUP_USER_IDS
        ? process.env.BACKUP_USER_IDS.split(',').map(id => id.trim()).filter(Boolean)
        : [],

    controlPanelChannelIds: process.env.CONTROL_PANEL_CHANNEL_IDS
        ? process.env.CONTROL_PANEL_CHANNEL_IDS.split(',').map(id => id.trim()).filter(Boolean)
        : [],

    logChannelIds: {
        purchase: process.env.LOG_PURCHASE_CHANNEL_ID || '',
        deposit: process.env.LOG_DEPOSIT_CHANNEL_ID || '',
        restock: process.env.LOG_RESTOCK_CHANNEL_ID || '',
        license: process.env.LICENSE_LOG_CHANNEL_ID || '',
    },
    fintarApiKey: String(process.env.FINTAR_API_KEY || '').trim(),
    fintarWebhookSecret: String(process.env.FINTAR_WEBHOOK_SECRET || '').trim(),
    
    colors: {
        primary: 0x4A4A4A,
        success: 0x2ECC71,
        error: 0xE74C3C,
        info: 0x4A4A4A,
        warning: 0xF39C12,
    },

    emoji: {
        wl: '<a:WL:1412193908003311707>',
        dl: '<a:DL:1412194887058591835>',
        bgl: '<a:BGL:1412194893270487120>',
        success: '<a:CEKLIS:1412211818788683856>',
        error: '<a:CLOSE:1412211821955518545>',
        warning: '<a:Warning_1:1412183191875358843>',
        cart: '<:redcart:1581226199835738276>',
        balance: '<a:SEGEPOK:1412194883283976203>',
        deposit: '<a:globe27:1412183085004619917>',
        stock: '<a:BOX:1450521902627029143>',
        user: '<:BOT:1412201376938856539>',
        loading: '<a:LOADING:1412211815210815610>',
        arrow: '<a:vaarrow:1412183175555452999>',
        crown: '<a:ckk_king:1412182977974243569>',
        blue_crown: '<a:bluecrown:1412182936219942994>',
        admin: '<a:MEGAPHONE:1412211809934512238>',
        coin: '<a:Coin:1412183024724082838>',
        faq: '<a:FAQS:1450516721374068868>',
        verify: '<a:Verify:1412183180668174500>',
        fire: '<a:aredcrown:1412182876174291024>',
        back: '<a:CEKLISB:1412315218641551440>',
        qris: '<:qris:1583004147890790500>',
    }
}
