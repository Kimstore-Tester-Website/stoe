const {
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    AttachmentBuilder,
    FileUploadBuilder,
    LabelBuilder,
    MessageFlags,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js')

const config = require('../config')
const Product = require('../models/product')
const Purchase = require('../models/purchase')
const ScriptAccess = require('../models/script_access')
const LicenseTransferPayment = require('../models/license_transfer_payment')
const User = require('../models/user')
const PanelState = require('../models/panel_state')
const mongoose = require('mongoose')

const { isOwner } = require('../services/access')
const { setOwnerLicense, removeOwnerLicense } = require('../services/license_owner')
const { logLicenseActivity } = require('../services/license_logs')
const { refreshBuyerLicensePanel } = require('../services/license_buyer_ui')
const { updateLicenseTransferQrisDmStatus } = require('../services/license_transfer_qris_dm_status')
const { getOrCreateUser, addBalance, removeBalance, escapeRegExp } = require('../services/store')
const {
    listManualReview,
    getPurchase,
    resolveDelivered,
    addReviewNote,
} = require('../services/purchase_recovery')
const settings = require('../services/settings')
const { parseCurrencyToWL, formatCurrency, formatIDR, formatProductPrice, formatScriptPriceText } = require('../services/currency')
const { logRestock, sendBackupDM, logDeposit } = require('../services/logs')
const qrisService = require('../services/qris')
const { startPanelRefresh } = require('../services/panel_refresh')
const { buildProductListPanel, buildTopUpPanel, refreshPanelTimestamp } = require('../services/embeds')

const {
    buildControlPanel,
    buildProductsView,
    buildProductMenu,
    buildUsersView,
    buildUserPickView,
    buildSendPanelsMenu,
    buildProductOverviewView,
    buildRecoveryView,
    buildRecoveryDetail,
    buildQrisListView,
    buildQrisDetail,
    buildUserInfoText,
    buildLicenseUserSearchView,
    buildLicenseProductPickView,
    buildOwnerLicenseDetail,
    buildLicenseRemoveConfirm,
} = require('../services/owner_ui')

const STORE_INTERVAL = 30
const pendingCategory = new Map()
const { resetSelectMessage } = require('../services/interaction')

function deny(interaction) {
    return interaction.reply({
        content: `${config.emoji.error} You do not have access.`,
        flags: MessageFlags.Ephemeral,
    })
}

function productIdFrom(customId, prefix) {
    return customId.slice(prefix.length).toLowerCase().trim()
}

function parseUserId(raw) {
    const match = String(raw == null ? '' : raw).match(/(\d{5,})/)
    return match ? match[1] : null
}

async function findProduct(productId) {
    return Product.findOne({
        productId: String(productId == null ? '' : productId).toLowerCase().trim(),
    })
}

function selectEmoji(raw) {
    const value = String(raw == null ? '' : raw).trim()
    if (!value) return undefined

    const match = value.match(/^<(a?):([A-Za-z0-9_]+):(\d+)>$/)

    if (match) {
        return {
            animated: match[1] === 'a',
            name: match[2],
            id: match[3],
        }
    }

    return value
}

function productMenuPayload(product, statusMessage = '') {
    const menu = buildProductMenu(product)

    return {
        content: [statusMessage, menu.content]
            .filter(Boolean)
            .join('\n\n'),
        embeds: [],
        components: menu.components,
    }
}

function productUpdatePayload(product, statusMessage) {
    const menu = buildProductMenu(product)

    const details = menu.content
        .split('\n')
        .slice(2)
        .join('\n')
        .trim()

    return {
        content: [statusMessage, details]
            .filter(Boolean)
            .join('\n\n'),
        embeds: [],
        components: menu.components,
    }
}

function formatOwnerProductPrice(product, priceIDR = product.priceIDR) {
    const rate = settings.getSync('gtid_buy_rate_dl', 0)

    return product.isScript
        ? formatScriptPriceText(priceIDR, rate)
        : formatProductPrice(priceIDR, rate)
}

function buildScriptProductStatus(product, successMessage) {
    const statusMessage = [
        successMessage,
        `${config.emoji.arrow} Type: **Script Product**`,
        `${config.emoji.arrow} Product ID: **${product.productId}**`,
        `${config.emoji.arrow} Product Price: **${formatOwnerProductPrice(product)}**`,
        `${config.emoji.arrow} Category: **${product.category}**`,
        `${config.emoji.arrow} Channel: ${product.scriptChannelId ? `<#${product.scriptChannelId}>` : '**Not set**'}`,
        `${config.emoji.arrow} Role: ${product.buyerRoleIds.length > 0 ? product.buyerRoleIds.map(id => `<@&${id}>`).join(', ') : '**Not set**'}`,
    ]

    statusMessage.push(
        '',
        product.active
            ? `${config.emoji.success} Script Setup: **Completed, product visible in store**`
            : `${config.emoji.warning} Script Setup: **Incomplete, product hidden from store**`
    )

    return statusMessage.join('\n')
}

async function controlPayload(statusMessage = '') {
    const [products, activeLicenses] = await Promise.all([
        Product.find({}),
        ScriptAccess.countDocuments({
            licenseIdentity: { $type: 'string' },
        }),
    ])

    return buildControlPanel(products, activeLicenses, statusMessage)
}

async function saveControlState(guildId, channelId, messageId) {
    await PanelState.findOneAndUpdate(
        { guildId, kind: 'control' },
        {
            guildId,
            kind: 'control',
            channelId,
            messageId,
            updatedAt: new Date(),
        },
        { upsert: true }
    )
}

async function refreshControlPanel(client, guildId) {
    const state = await PanelState.findOne({
        guildId,
        kind: 'control',
    })

    if (!state || !state.channelId || !state.messageId) return false
    if (!config.controlPanelChannelIds.includes(String(state.channelId))) return false

    try {
        const channel = await client.channels.fetch(state.channelId)
        const message = await channel.messages.fetch(state.messageId)

        await message.edit(await controlPayload())
        return true
    } catch (err) {
        return false
    }
}

function stripModalEmoji(value) {
    return String(value ?? '')
        .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, '')
        .replace(/\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?/gu, '')
        .replace(/[\u200D\uFE0E\uFE0F]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim()
}

function textInput(customId, label, style, options = {}) {
    const input = new TextInputBuilder()
        .setCustomId(customId)
        .setLabel(stripModalEmoji(label).slice(0, 45))
        .setStyle(style)
        .setRequired(options.required !== false)

    if (options.placeholder) {
        input.setPlaceholder(stripModalEmoji(options.placeholder).slice(0, 100))
    }

    if (options.maxLength) {
        input.setMaxLength(options.maxLength)
    }

    return input
}

function showModal(interaction, customId, title, inputs) {
    const modal = new ModalBuilder()
        .setCustomId(customId)
        .setTitle(stripModalEmoji(title).slice(0, 45))

    for (const input of inputs) {
        modal.addComponents(
            new ActionRowBuilder().addComponents(input)
        )
    }

    return interaction.showModal(modal)
}

function isEphemeralSource(interaction) {
    return Boolean(
        interaction.message?.flags?.has(MessageFlags.Ephemeral)
    )
}

async function present(interaction, payload) {
    if (isEphemeralSource(interaction)) {
        return interaction.update(payload)
    }

    return interaction.reply({
        ...payload,
        flags: MessageFlags.Ephemeral,
    })
}

async function deferOwnerResponse(interaction) {
    if (isEphemeralSource(interaction)) {
        return interaction.deferUpdate()
    }

    return interaction.deferReply({
        flags: MessageFlags.Ephemeral,
    })
}

async function updateProductManagerMessage(interaction, statusMessage) {
    const products = await Product.find({})
    const view = buildProductsView(products, statusMessage)

    return interaction.editReply({
        content: null,
        ...view,
    })
}

function controlChannelBlocked(channelId) {
    if (config.controlPanelChannelIds.length === 0) {
        return 'CONTROL_PANEL_CHANNEL_IDS is empty in .env. Add at least one channel ID that may host the control panel, then restart the bot.'
    }

    if (!config.controlPanelChannelIds.includes(String(channelId))) {
        return 'That channel is not listed in CONTROL_PANEL_CHANNEL_IDS, so the control panel cannot be posted there.'
    }

    return null
}

async function refreshPanel(interaction) {
    const refreshed = await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    if (refreshed) {
        return interaction.reply({
            content: `${config.emoji.success} Control panel refreshed.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const blocked = controlChannelBlocked(interaction.channel.id)

    if (blocked) {
        return interaction.reply({
            content: `${config.emoji.warning} The stored control panel is gone and a new one cannot be posted here. ${blocked}`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const message = await interaction.channel.send(await controlPayload())

    await saveControlState(
        interaction.guild.id,
        interaction.channel.id,
        message.id
    )

    return interaction.reply({
        content: `${config.emoji.success} The stored control panel was gone, so a new one was posted in <#${interaction.channel.id}>.`,
        flags: MessageFlags.Ephemeral,
    })
}

async function hubNav(interaction) {
    const value = interaction.values[0]

    if (value === 'nav_products') {
        const products = await Product.find({})
        return present(interaction, buildProductsView(products))
    }

    if (value === 'nav_create') {
        return openCreateModal(interaction)
    }

    if (value === 'nav_stock') {
        return showProductOverview(interaction)
    }

    if (value === 'nav_users') {
        return present(interaction, buildUsersView())
    }

    if (value === 'nav_licenseIdentity') {
        return present(interaction, buildLicenseUserSearchView())
    }

    if (value === 'nav_panels') {
        return openSendPanels(interaction)
    }

    if (value === 'nav_recovery') {
        const purchases = await listManualReview()
        return present(interaction, buildRecoveryView(purchases))
    }
}

async function routeUserSelect(interaction) {
    const action = interaction.customId.slice('ctrl_upick_'.length)
    const userId = interaction.values[0]

    if (action === 'check') {
        const user = await User.findOne({ discordId: userId })

        return interaction.update({
            content: user
                ? buildUserInfoText(user)
                : `${config.emoji.error} User is not registered in the database.`,
            embeds: [],
            components: buildUserPickView('check').components,
        })
    }

    if (action === 'add') {
        return showModal(
            interaction,
            `ctrl_m_uadd_${userId}`,
            'Add Balance',
            [
                textInput(
                    'amount',
                    'Amount (example: 1BGL, 5DL, 100WL)',
                    TextInputStyle.Short,
                    { placeholder: '5DL', maxLength: 32 }
                ),
            ]
        )
    }

    if (action === 'remove') {
        return showModal(
            interaction,
            `ctrl_m_uremove_${userId}`,
            'Remove Balance',
            [
                textInput(
                    'amount',
                    'Amount (example: 1BGL, 5DL, 100WL)',
                    TextInputStyle.Short,
                    { placeholder: '5DL', maxLength: 32 }
                ),
            ]
        )
    }
}

async function userMenu(interaction) {
    const value = interaction.values[0]

    if (value === 'u_add') {
        return present(interaction, buildUserPickView('add'))
    }

    if (value === 'u_remove') {
        return present(interaction, buildUserPickView('remove'))
    }

    if (value === 'u_check') {
        return present(interaction, buildUserPickView('check'))
    }
}

async function openSendPanels(interaction) {
    const categories = await Product.distinct('category')

    const activeResults = await Promise.all(
        categories.map(async category => {
            const exists = await Product.exists({
                category: {
                    $regex: `^${escapeRegExp(category)}$`,
                    $options: 'i',
                },
                active: true,
            })

            return exists
                ? String(category).toLowerCase()
                : null
        })
    )

    const activeCategories = new Set(
        activeResults.filter(Boolean)
    )

    return present(
        interaction,
        buildSendPanelsMenu(categories, activeCategories, null)
    )
}

async function openProductMenu(interaction, productId) {
    const product = await findProduct(productId)

    if (!product) {
        return interaction.reply({
            content: `${config.emoji.error} Product not found. The list may be stale, click **Refresh Panel** on the control panel.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return present(interaction, buildProductMenu(product))
}

async function selectProduct(interaction) {
    const value = interaction.values[0]

    if (value === 'ctrl_none') {
        return interaction.reply({
            content: `${config.emoji.error} No products yet. Use Create Product first.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return openProductMenu(interaction, value)
}

const PRODUCT_ACTIONS = {
    act_rename: openProductNameModal,
    act_rename_id: openProductIdModal,
    act_category: openProductCategoryModal,
    act_fiat: openProductFiatModal,
    act_add_stock: openAddStockModal,
    act_delete_stock: openDeleteStockModal,
    act_send_stock: openSendStockModal,
    act_script: toggleScript,
    act_delete: openDeleteProductModal,
}

async function productAction(interaction) {
    const productId = productIdFrom(
        interaction.customId,
        'ctrl_p_act_'
    )

    const action = interaction.values[0]
    const product = await findProduct(productId)

    if (!product) {
        return interaction.reply({
            content: `${config.emoji.error} Product not found.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const stockActions = [
        'act_add_stock',
        'act_delete_stock',
        'act_send_stock',
    ]

    if (product.isScript && stockActions.includes(action)) {
        return interaction.reply({
            content: `${config.emoji.error} Stock actions are only available for Item Products.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const handler = PRODUCT_ACTIONS[action]

    if (handler) {
        return handler(interaction, productId)
    }
}

async function selectFilter(interaction) {
    const value = interaction.values[0]

    if (value === 'ctrl_no_categories') {
        return interaction.reply({
            content: `${config.emoji.error} No categories available. Create a product first.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const category = value.startsWith('ctrl_cat_')
        ? value.slice('ctrl_cat_'.length)
        : value

    pendingCategory.set(interaction.user.id, category)

    const categories = await Product.distinct('category')   

    const activeResults = await Promise.all(
        categories.map(async item => {
            const exists = await Product.exists({
                category: {
                    $regex: `^${escapeRegExp(item)}$`,
                    $options: 'i',
                },
                active: true,
            })  

            return exists ? String(item).toLowerCase() : null
        })
    )   

    const activeCategories = new Set(
        activeResults.filter(Boolean)
    )   

    return interaction.update({
        content: `${config.emoji.success} Store panel filter set to **${category}**. Now pick the store panel target channel.`,
        ...buildSendPanelsMenu(categories, activeCategories, category),
    })
}

async function sendStorePanel(interaction) {
    const category = pendingCategory.get(interaction.user.id)

    if (!category) {
        return interaction.reply({
            content: `${config.emoji.error} Select a product category first before choosing the target channel.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    await deferOwnerResponse(interaction)

    let channel

    try {
        channel = await interaction.guild.channels.fetch(
            interaction.values[0]
        )
    } catch (err) {
        return interaction.editReply({
            content: `${config.emoji.error} Channel not found or not accessible.`,
        })
    }

    pendingCategory.delete(interaction.user.id)

    const query = {
        active: true,
        category: {
            $regex: escapeRegExp(category),
            $options: 'i',
        },
    }

    const products = await Product.find(query)

    if (products.length === 0) {
        return interaction.editReply({
            content: `${config.emoji.error} No active products found in category **${category}**.`,
        })
    }

    refreshPanelTimestamp()

    const storeMessage = await channel.send(
        buildProductListPanel(products)
    )

    const panelKind = `store:${storeMessage.id}`

    await PanelState.findOneAndUpdate(
        {
            guildId: interaction.guild.id,
            kind: panelKind,
        },
        {
            guildId: interaction.guild.id,
            kind: panelKind,
            channelId: channel.id,
            messageId: storeMessage.id,
            query,
            updatedAt: new Date(),
        },
        { upsert: true, new: true }
    )

    startPanelRefresh(
        [storeMessage],
        query,
        STORE_INTERVAL
    )

    return interaction.editReply({
        content: `${config.emoji.success} Store panel sent to <#${channel.id}> (category: **${category}**). Refreshing every **${STORE_INTERVAL}** seconds.`,
    })
}

async function sendTopUpPanel(interaction) {
    await deferOwnerResponse(interaction)

    let channel

    try {
        channel = await interaction.guild.channels.fetch(
            interaction.values[0]
        )
    } catch (err) {
        return interaction.editReply({
            content: `${config.emoji.error} Channel not found or not accessible.`,
        })
    }

    await channel.send(buildTopUpPanel())

    return interaction.editReply({
        content: `${config.emoji.success} Top up panel sent to <#${channel.id}>.`,
    })
}

async function showProductOverview(interaction) {
    const products = await Product.find({})

    if (products.length === 0) {
        return interaction.reply({
            content: `${config.emoji.error} No products found.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return present(
        interaction,
        buildProductOverviewView(products)
    )
}

async function openCreateModal(interaction) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId('ctrl_create_type')
        .setPlaceholder('Choose a product type...')
        .addOptions(
            {
                label: 'Normal Product',
                value: 'normal',
                emoji: selectEmoji(config.emoji.crown),
                description: 'Stock-based product delivery',
            },
            {
                label: 'Script Product',
                value: 'script',
                emoji: selectEmoji(config.emoji.blue_crown),
                description: 'Role-based script access',
            }
        )

    return present(interaction, {
        content: `${config.emoji.success} **Create Product**\n${config.emoji.arrow} Choose the type of product you want to create.`,
        embeds: [],
        components: [
            new ActionRowBuilder().addComponents(menu),
        ],
    })
}

async function openCreateFormModal(interaction, productType) {
    const isScript = productType === 'script'

    return showModal(
        interaction,
        `ctrl_m_create_${productType}`,
        isScript ? `${config.emoji.blue_crown} Create Script Product` : `${config.emoji.cart} Create Normal Product`,
        [
            textInput(
                'product_id',
                `${config.emoji.stock} Product ID (Unique)`,
                TextInputStyle.Short,
                {
                    placeholder: 'acc-buah-30',
                    maxLength: 80,
                }
            ),
            textInput(
                'product_name',
                `${config.emoji.cart} Product Name`,
                TextInputStyle.Short,
                {
                    placeholder: 'Surat Bypass Regist',
                    maxLength: 100,
                }
            ),
            textInput(
                'product_price',
                `${config.emoji.coin} Product Price (IDR)`,
                TextInputStyle.Short,
                {
                    placeholder: '50000',
                    maxLength: 15,
                }
            ),
            textInput(
                'product_category',
                `${config.emoji.blue_crown} Category (Optional)`,
                TextInputStyle.Short,
                {
                    required: false,
                    placeholder: 'General',
                    maxLength: 50,
                }
            ),
        ]
    )
}

async function selectCreateType(interaction) {
    const productType = interaction.values[0]

    if (!['normal', 'script'].includes(productType)) {
        return interaction.reply({
            content: `${config.emoji.error} Invalid product type.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return openCreateFormModal(
        interaction,
        productType
    )
}

async function submitCreate(interaction) {
    await deferOwnerResponse(interaction)

    const productType = interaction.customId.endsWith('_script')
        ? 'script'
        : 'normal'

    const productId = interaction.fields
        .getTextInputValue('product_id')
        .toLowerCase()
        .trim()

    const name = interaction.fields
        .getTextInputValue('product_name')
        .trim()

    const priceRaw = interaction.fields
        .getTextInputValue('product_price')
        .trim()

    const priceIDR = Number(priceRaw)

    const category = interaction.fields
        .getTextInputValue('product_category')
        .trim() || 'General'

    if (!productId) {
        return interaction.editReply({
            content: `${config.emoji.error} Product ID is required.`,
        })
    }

    if (!name) {
        return interaction.editReply({
            content: `${config.emoji.error} Product name is required.`,
        })
    }

    if (
        !/^\d+$/.test(priceRaw) ||
        !Number.isSafeInteger(priceIDR) ||
        priceIDR <= 0
    ) {
        return interaction.editReply({
            content: `${config.emoji.error} Invalid IDR price. Enter a whole number greater than 0, for example: \`50000\`.`,
        })
    }

    const exists = await Product.findOne({ productId })

    if (exists) {
        return interaction.editReply({
            content: `${config.emoji.error} A product with ID \`${productId}\` already exists.`,
        })
    }

    const product = await Product.create({
        productId,
        name,
        price: 0,
        fiatPrice: 0,
        priceIDR,
        category,
        isScript: productType === 'script',
        active: false,
    })

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    const statusMessage = [
        `${config.emoji.success} Product **${product.name}** created successfully!`,
        `${config.emoji.arrow} Type: **${product.isScript ? 'Script Product' : 'Normal Product'}**`,
        `${config.emoji.arrow} Product ID: **${product.productId}**`,
        `${config.emoji.arrow} Price: **${formatOwnerProductPrice(product)}**`,
        `${config.emoji.arrow} Category: **${product.category}**`,
    ].join('\n')

    const view = buildProductMenu(product)

    if (product.isScript) {
        return interaction.editReply({
            content: buildScriptProductStatus(
                product,
                `${config.emoji.success} Script Product created successfully!`
            ),
            embeds: [],
            components: view.components,
        })
    }

    return interaction.editReply({
        content: statusMessage,
        embeds: [],
        components: view.components,
    })
}

async function openProductNameModal(interaction, productId) {
    return showModal(
        interaction,
        `ctrl_m_p_name_${productId}`,
        'Rename Product',
        [
            textInput(
                'new_name',
                'New product name',
                TextInputStyle.Short,
                {
                    placeholder: 'Surat Bypass Regist V2',
                    maxLength: 100,
                }
            ),
        ]
    )
}

async function openProductIdModal(interaction, productId) {
    return showModal(
        interaction,
        `ctrl_m_p_rename_id_${productId}`,
        'Rename Code ID',
        [
            textInput(
                'new_product_id',
                'New Product Code ID',
                TextInputStyle.Short,
                {
                    placeholder: 'new-product-code',
                    maxLength: 80,
                }
            ),
        ]
    )
}

async function submitProductId(interaction) {
    await deferOwnerResponse(interaction)

    const oldProductId = productIdFrom(
        interaction.customId,
        'ctrl_m_p_rename_id_'
    )

    const product = await findProduct(oldProductId)

    if (!product) {
        return updateProductManagerMessage(
            interaction,
            `${config.emoji.error} Product not found.`
        )
    }

    const newProductId = interaction.fields
        .getTextInputValue('new_product_id')
        .trim()
        .toLowerCase()

    if (!newProductId) {
        return interaction.editReply(
            productMenuPayload(
                product,
                `${config.emoji.error} Product Code ID is required.`
            )
        )
    }

    if (newProductId.length > 80) {
        return interaction.editReply(
            productMenuPayload(
                product,
                `${config.emoji.error} Product Code ID cannot exceed 80 characters.`
            )
        )
    }

    if (newProductId === oldProductId) {
        return interaction.editReply(
            productMenuPayload(
                product,
                `${config.emoji.warning} The new Code ID is identical to the current Code ID.`
            )
        )
    }

    try {
        const updatedProduct = await Product.findOneAndUpdate(
            {
                _id: product._id,
                productId: oldProductId,
            },
            {
                $set: { productId: newProductId },
            },
            {
                new: true,
                runValidators: true,
            }
        )

        if (!updatedProduct) {
            return interaction.editReply(
                productMenuPayload(
                    product,
                    `${config.emoji.error} Product could not be updated. Please try again.`
                )
            )
        }

        await refreshControlPanel(
            interaction.client,
            interaction.guild.id
        )

        return interaction.editReply(
            productMenuPayload(
                updatedProduct,
                `${config.emoji.success} Product Code ID updated from **${oldProductId}** to **${newProductId}**.`
            )
        )
    } catch (error) {
        if (error.code === 11000) {
            return interaction.editReply(
                productMenuPayload(
                    product,
                    `${config.emoji.error} Product Code ID \`${newProductId}\` is already being used.`
                )
            )
        }

        throw error
    }
}

async function submitProductName(interaction) {
    await deferOwnerResponse(interaction)

    const product = await findProduct(
        productIdFrom(interaction.customId, 'ctrl_m_p_name_')
    )

    if (!product) {
        return updateProductManagerMessage(
            interaction,
            `${config.emoji.error} Product not found.`
        )
    }

    const oldName = product.name
    const newName = interaction.fields
        .getTextInputValue('new_name')
        .trim()

    if (!newName) {
        return interaction.editReply(
            productMenuPayload(
                product,
                `${config.emoji.error} Product name is required.`
            )
        )
    }

    product.name = newName
    await product.save()

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    return interaction.editReply(
        productMenuPayload(
            product,
            `${config.emoji.success} Product name updated from **${oldName}** to **${newName}**.`
        )
    )
}

async function openProductCategoryModal(interaction, productId) {
    const product = await findProduct(productId)

    if (!product) {
        return interaction.reply({
            content: `${config.emoji.error} Product not found.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return showModal(
        interaction,
        `ctrl_m_p_category_${productId}`,
        'Rename Category',
        [
            textInput(
                'new_category',
                'New category name',
                TextInputStyle.Short,
                {
                    placeholder: product.category || 'General',
                    maxLength: 50,
                }
            ),
        ]
    )
}

async function submitProductCategory(interaction) {
    await deferOwnerResponse(interaction)

    const product = await findProduct(
        productIdFrom(interaction.customId, 'ctrl_m_p_category_')
    )

    if (!product) {
        return updateProductManagerMessage(
            interaction,
            `${config.emoji.error} Product not found.`
        )
    }

    const newCategory = interaction.fields
        .getTextInputValue('new_category')
        .trim()

    if (!newCategory) {
        return interaction.editReply(
            productMenuPayload(
                product,
                `${config.emoji.error} Category name is required.`
            )
        )
    }

    if (newCategory.length > 50) {
        return interaction.editReply(
            productMenuPayload(
                product,
                `${config.emoji.error} Category name cannot exceed 50 characters.`
            )
        )
    }

    const oldCategory = product.category

    product.category = newCategory
    await product.save()

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    const statusMessage = [
        `${config.emoji.success} Product category updated successfully!`,
        `${config.emoji.arrow} Previous Category: **${oldCategory}**`,
        `${config.emoji.arrow} New Category: **${newCategory}**`,
    ].join('\n')

    return interaction.editReply(
        productMenuPayload(product, statusMessage)
    )
}

async function openProductFiatModal(interaction, productId) {
    const product = await findProduct(productId)

    if (!product) {
        return interaction.reply({
            content: `${config.emoji.error} Product not found.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return showModal(
        interaction,
        `ctrl_m_p_fiat_${productId}`,
        'Change Product Price',
        [
            textInput(
                'new_fiat',
                'New product price (IDR)',
                TextInputStyle.Short,
                {
                    placeholder: String(product.priceIDR || ''),
                    maxLength: 15,
                }
            ),
        ]
    )
}

async function submitProductFiat(interaction) {
    await deferOwnerResponse(interaction)

    const product = await findProduct(
        productIdFrom(interaction.customId, 'ctrl_m_p_fiat_')
    )

    if (!product) {
        return updateProductManagerMessage(
            interaction,
            `${config.emoji.error} Product not found.`
        )
    }

    const oldPrice = product.priceIDR

    const priceRaw = interaction.fields
        .getTextInputValue('new_fiat')
        .trim()

    const newPrice = Number(priceRaw)

    if (
        !/^\d+$/.test(priceRaw) ||
        !Number.isSafeInteger(newPrice) ||
        newPrice <= 0
    ) {
        return interaction.editReply(
            productMenuPayload(
                product,
                `${config.emoji.error} Invalid IDR price. Enter a whole number greater than 0, for example: \`50000\`.`
            )
        )
    }

    product.priceIDR = newPrice
    await product.save()

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    return interaction.editReply(
        productMenuPayload(
            product,
            `${config.emoji.success} Product price updated from **${formatOwnerProductPrice(product, oldPrice)}** to **${formatOwnerProductPrice(product, newPrice)}**.`
        )
    )
}

async function openAddStockModal(interaction, productId) {
    const stockInput = textInput(
        'stock_items',
        'Stock items (paste one per line)',
        TextInputStyle.Paragraph,
        {
            placeholder: 'item one\nitem two\nitem three',
            maxLength: 4000,
            required: false,
        }
    )

    const stockFile = new FileUploadBuilder()
        .setCustomId('stock_file')
        .setFileTypes('.txt')
        .setMinValues(0)
        .setMaxValues(1)
        .setRequired(false)

    const fileLabel = new LabelBuilder()
        .setLabel('Upload stock file (.txt)')
        .setDescription('One stock item per line. You can use this or the manual input above.')
        .setFileUploadComponent(stockFile)

    const modal = new ModalBuilder()
        .setCustomId(`ctrl_m_p_addstock_${productId}`)
        .setTitle('Add Stock')
        .addComponents(
            new ActionRowBuilder().addComponents(stockInput)
        )
        .addLabelComponents(fileLabel)

    return interaction.showModal(modal)
}

async function submitAddStock(interaction) {
    await deferOwnerResponse(interaction)

    const product = await findProduct(
        productIdFrom(interaction.customId, 'ctrl_m_p_addstock_')
    )

    if (!product) {
        return interaction.editReply({
            content: `${config.emoji.error} Product not found.`,
        })
    }

    if (product.isScript) {
        return interaction.editReply({
            content: `${config.emoji.error} Add Stock is only available for Item Products.`,
        })
    }

    const manualText = interaction.fields
        .getTextInputValue('stock_items')
        .trim()

    let fileText = ''

    const uploadedFiles = interaction.fields.getUploadedFiles('stock_file')
    const attachment = uploadedFiles?.first()

    if (uploadedFiles?.size > 1) {
        return interaction.editReply({
            content: `${config.emoji.error} Please upload only one .txt file at a time.`,
        })
    }

    if (attachment) {
        if (!String(attachment.name || '').toLowerCase().endsWith('.txt')) {
            return interaction.editReply({
                content: `${config.emoji.error} Invalid file. Please upload a .txt file.`,
            })
        }

        const maxFileSize = 8 * 1024 * 1024

        if (
            !Number.isSafeInteger(attachment.size) ||
            attachment.size < 1 ||
            attachment.size > maxFileSize
        ) {
            return interaction.editReply({
                content: `${config.emoji.error} The .txt file must be between 1 byte and 8 MB.`,
            })
        }

        let fileUrl

        try {
            fileUrl = new URL(attachment.url)
        } catch {
            return interaction.editReply({
                content: `${config.emoji.error} Could not read the uploaded file URL.`,
            })
        }

        if (fileUrl.hostname !== 'cdn.discordapp.com') {
            return interaction.editReply({
                content: `${config.emoji.error} Invalid upload source.`,
            })
        }

        let response

        try {
            response = await fetch(fileUrl, {
                redirect: 'error',
            })
        } catch {
            return interaction.editReply({
                content: `${config.emoji.error} Failed to download the uploaded file. Please try again.`,
            })
        }

        if (!response.ok) {
            return interaction.editReply({
                content: `${config.emoji.error} Failed to download the uploaded file. Please try again.`,
            })
        }

        let buffer

        try {
            buffer = Buffer.from(await response.arrayBuffer())

            if (buffer.length > maxFileSize) {
                return interaction.editReply({
                    content: `${config.emoji.error} The .txt file must not exceed 8 MB.`,
                })
            }

            fileText = new TextDecoder('utf-8', {
                fatal: true,
            }).decode(buffer)

            if (fileText.includes('\0')) {
                throw new Error('Invalid text file')
            }

            fileText = fileText.replace(/^\uFEFF/, '')
        } catch {
            return interaction.editReply({
                content: `${config.emoji.error} The uploaded file is not a valid UTF-8 text file.`,
            })
        }
    }

    const submittedLines = [
        ...manualText.split(/\r?\n/),
        ...fileText.split(/\r?\n/),
    ]
        .map(line => line.trim())
        .filter(Boolean)

    const lines = [...new Set(submittedLines)]  

    if (lines.length === 0) {
        return interaction.editReply({
            content: `${config.emoji.error} No new stock items provided.`,
        })
    }

    const currentProduct = await Product.findOne({
        _id: product._id,
        isScript: false,
    }).select({ stock: 1 })

    if (!currentProduct) {
        return interaction.editReply({
            content: `${config.emoji.error} Product not found or is no longer an Item Product.`,
        })
    }

    const previousStockCount = currentProduct.stock.length

    const updatedProduct = await Product.findOneAndUpdate(
        {
            _id: product._id,
            isScript: false,
            stock: currentProduct.stock,
        },
        [
            {
                $set: {
                    stock: {
                        $concatArrays: [
                            {
                                $ifNull: ['$stock', []],
                            },
                            {
                                $reduce: {
                                    input: {
                                        $literal: lines,
                                    },
                                    initialValue: [],
                                    in: {
                                        $cond: [
                                            {
                                                $or: [
                                                    {
                                                        $in: [
                                                            '$$this',
                                                            {
                                                                $ifNull: ['$stock', []],
                                                            },
                                                        ],
                                                    },
                                                    {
                                                        $in: [
                                                            '$$this',
                                                            '$$value',
                                                        ],
                                                    },
                                                ],
                                            },
                                            '$$value',
                                            {
                                                $concatArrays: [
                                                    '$$value',
                                                    ['$$this'],
                                                ],
                                            },
                                        ],
                                    },
                                },
                            },
                        ],
                    },
                    active: true,
                },
            },
        ],
        {
            new: true,
        }
    )

    if (!updatedProduct) {
        return interaction.editReply({
            content: `${config.emoji.warning} Stock changed while processing this upload. No stock was added by this attempt. Please retry.`,
        })
    }

    const addedCount = updatedProduct.stock.length - previousStockCount

    const duplicateCount = submittedLines.length - addedCount

    if (addedCount > 0) {
        await logRestock(
            interaction.guild,
            [
                `${config.emoji.success} **Product Restocked**`,
                `${config.emoji.arrow} Product Name: **${updatedProduct.name}** (${updatedProduct.productId})`,
                `${config.emoji.arrow} Added: **${addedCount}** item(s)`,
                `${config.emoji.arrow} Skipped Duplicates: **${duplicateCount}** item(s)`,
                `${config.emoji.arrow} Total Stock: **${updatedProduct.stock.length}**`,
            ].join('\n')
        )
    }

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    const statusMessage = addedCount > 0
        ? [
            `${config.emoji.success} Successfully added **${addedCount}** new item(s) to **${updatedProduct.name}**.`,
            `${config.emoji.arrow} Skipped Duplicates: **${duplicateCount}**`,
            `${config.emoji.arrow} Total Stock: **${updatedProduct.stock.length}**`,
        ].join('\n')
        : [
            `${config.emoji.warning} No new stock was added to **${updatedProduct.name}**.`,
            `${config.emoji.arrow} All **${duplicateCount}** submitted item(s) already exist.`,
            `${config.emoji.arrow} Total Stock: **${updatedProduct.stock.length}**`,
        ].join('\n')

    return interaction.editReply(
        productMenuPayload(
            updatedProduct,
            statusMessage
        )
    )
}

async function openDeleteStockModal(interaction, productId) {
    return showModal(
        interaction,
        `ctrl_m_p_delstock_${productId}`,
        'Delete Stock',
        [
            textInput(
                'amount',
                'Amount to delete (leave empty for ALL stock)',
                TextInputStyle.Short,
                {
                    required: false,
                    placeholder: '5',
                    maxLength: 4,
                }
            ),
        ]
    )
}

async function submitDeleteStock(interaction) {
    await deferOwnerResponse(interaction)

    const productId = productIdFrom(
        interaction.customId,
        'ctrl_m_p_delstock_'
    )

    const amountRaw = interaction.fields
        .getTextInputValue('amount')
        .trim()

    const wantsAll = amountRaw === ''
    const amount = Number.parseInt(amountRaw, 10)

    if (
        !wantsAll &&
        (
            !/^\d+$/.test(amountRaw) ||
            !Number.isSafeInteger(amount) ||
            amount < 1
        )
    ) {
        return interaction.editReply({
            content: `${config.emoji.error} Amount must be a positive number, or leave empty to delete ALL stock.`,
        })
    }

    const session = await Product.db.startSession()

    let deletedItems = []
    let productInfo = null

    try {
        await session.withTransaction(async () => {
            const product = await Product.findOne({
                productId,
                isScript: false,
            }).session(session)

            if (!product) {
                throw new Error('PRODUCT_NOT_FOUND')
            }

            const currentStock = [...product.stock]

            if (currentStock.length === 0) {
                throw new Error('NO_STOCK')
            }

            const deleteAmount = wantsAll
                ? currentStock.length
                : amount

            if (deleteAmount > currentStock.length) {
                throw new Error('NOT_ENOUGH_STOCK')
            }

            deletedItems = currentStock.slice(-deleteAmount)

            const remainingStock = currentStock.slice(
                0,
                currentStock.length - deleteAmount
            )

            const result = await Product.updateOne(
                {
                    _id: product._id,
                    isScript: false,
                },
                {
                    $set: {
                        stock: remainingStock,
                    },
                },
                {
                    session,
                }
            )

            if (result.matchedCount !== 1) {
                throw new Error('PRODUCT_CHANGED')
            }

            productInfo = {
                productId: product.productId,
                name: product.name,
            }
        })
    } catch (err) {
        if (err.message === 'PRODUCT_NOT_FOUND') {
            return interaction.editReply({
                content: `${config.emoji.error} Product not found or is no longer an Item Product.`,
            })
        }

        if (err.message === 'NO_STOCK') {
            return interaction.editReply({
                content: `${config.emoji.warning} This product has no stock.`,
            })
        }

        if (err.message === 'NOT_ENOUGH_STOCK') {
            const latestProduct = await findProduct(productId)

            return interaction.editReply({
                content: `${config.emoji.error} Cannot delete **${amount}** items, only **${latestProduct ? latestProduct.stock.length : 0}** in stock.`,
            })
        }

        console.error('[DELETE STOCK] Transaction failed:', err)

        return interaction.editReply({
            content: `${config.emoji.error} Failed to delete stock. No items were deleted. Please try again.`,
        })
    } finally {
        await session.endSession()
    }

    const deleted = deletedItems.length

    try {
        const buffer = Buffer.from(
            deletedItems.join('\n'),
            'utf-8'
        )

        const attachment = new AttachmentBuilder(buffer, {
            name: `${productInfo.productId}_deleted_${deleted}items.txt`,
        })

        await interaction.user.send({
            content: `${config.emoji.arrow} Stock Deleted: **${deleted}** item(s) from **${productInfo.name}**`,
            files: [attachment],
        })
    } catch (err) {
        console.error('[DELETE STOCK DM] Failed:', err)

        await refreshControlPanel(
            interaction.client,
            interaction.guild.id
        )

        const latestProduct = await findProduct(productId)

        const warning = [
            `${config.emoji.success} Deleted **${deleted}** item(s) from product **${productInfo.name}**.`,
            `${config.emoji.warning} Could not send the deleted item(s) to your DM. Make sure your DMs are open.`,
            `${config.emoji.warning} The deletion has already been committed. Check the inventory before retrying.`,
        ].join('\n')

        if (!latestProduct) {
            return interaction.editReply({
                content: warning,
                embeds: [],
                components: [],
            })
        }

        return interaction.editReply(
            productMenuPayload(latestProduct, warning)
        )
    }

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    const latestProduct = await findProduct(productId)

    if (!latestProduct) {
        return interaction.editReply({
            content: `${config.emoji.success} Deleted **${deleted}** item(s) from **${productInfo.name}**. The product was subsequently removed.`,
            embeds: [],
            components: [],
        })
    }

    return interaction.editReply(
        productMenuPayload(
            latestProduct,
            [
                `${config.emoji.success} Deleted **${deleted}** item(s) from product **${productInfo.name}**.`,
                `${config.emoji.arrow} The deleted item(s) were sent to your DM as a .txt file.`,
            ].join('\n')
        )
    )
}

async function openSendStockModal(interaction, productId) {
    return showModal(
        interaction,
        `ctrl_m_p_sendstock_${productId}`,
        'Send Stock to Buyer',
        [
            textInput(
                'buyer_id',
                'Buyer Discord ID or mention',
                TextInputStyle.Short,
                {
                    placeholder: '1234567890',
                    maxLength: 32,
                }
            ),
            textInput(
                'amount',
                'Amount to send (leave empty for ALL stock)',
                TextInputStyle.Short,
                {
                    required: false,
                    placeholder: 'Leave empty to send ALL stock',
                    maxLength: 4,
                }
            ),
        ]
    )
}

async function submitSendStock(interaction) {
    await deferOwnerResponse(interaction)

    const productId = productIdFrom(
        interaction.customId,
        'ctrl_m_p_sendstock_'
    )

    const buyerId = parseUserId(
        interaction.fields.getTextInputValue('buyer_id')
    )

    if (!buyerId) {
        return interaction.editReply({
            content: `${config.emoji.error} Invalid buyer. Paste a valid Discord ID or mention.`,
        })
    }

    const amountRaw = interaction.fields
        .getTextInputValue('amount')
        .trim() 

    const wantsAll = amountRaw === ''
    const requestedAmount = Number.parseInt(amountRaw, 10)  

    if (
        !wantsAll &&
        (
            !/^\d+$/.test(amountRaw) ||
            !Number.isSafeInteger(requestedAmount) ||
            requestedAmount < 1
        )
    ) {
        return interaction.editReply({
            content: `${config.emoji.error} Amount must be a positive number, or leave empty to send ALL stock.`,
        })
    }

    let target

    try {
        target = await interaction.client.users.fetch(buyerId)
    } catch (err) {
        return interaction.editReply({
            content: `${config.emoji.error} User not found. Paste a valid Discord ID or mention.`,
        })
    }

    const session = await Product.db.startSession()

    let items = []
    let amount = 0
    let productInfo = null

    try {
        await session.withTransaction(async () => {
            const product = await Product.findOne({
                productId,
                isScript: false,
            }).session(session)

            if (!product) {
                throw new Error('PRODUCT_NOT_FOUND')
            }

            if (!product.stock.length) {
                throw new Error('NO_STOCK')
            }           

            amount = wantsAll
                ? product.stock.length
                : requestedAmount           

            if (product.stock.length < amount) {
                throw new Error('NOT_ENOUGH_STOCK')
            }           

            items = product.stock.slice(0, amount)          

            const remainingStock = product.stock.slice(amount)

            const result = await Product.updateOne(
                {
                    _id: product._id,
                    isScript: false,
                },
                {
                    $set: {
                        stock: remainingStock,
                    },
                    $inc: {
                        totalSold: amount,
                    },
                },
                {
                    session,
                }
            )

            if (result.matchedCount !== 1) {
                throw new Error('PRODUCT_CHANGED')
            }

            productInfo = {
                _id: product._id,
                productId: product.productId,
                name: product.name,
            }
        })
    } catch (err) {
        if (err.message === 'PRODUCT_NOT_FOUND') {
            return interaction.editReply({
                content: `${config.emoji.error} Product not found or is no longer an Item Product.`,
            })
        }

        if (err.message === 'NO_STOCK') {
            return interaction.editReply({
                content: `${config.emoji.warning} This product has no stock.`,
            })
        }

        if (err.message === 'NOT_ENOUGH_STOCK') {
            const latestProduct = await findProduct(productId)

            return interaction.editReply({
                content: `${config.emoji.error} Not enough stock. Available: **${latestProduct ? latestProduct.stock.length : 0}** item(s).`,
            })
        }

        console.error('[SEND STOCK RESERVATION] Error:', err)

        return interaction.editReply({
            content: `${config.emoji.error} Failed to reserve stock. No items were sent. Please try again.`,
        })
    } finally {
        await session.endSession()
    }

    const fileContent = items.join('\n')

    const attachment = new AttachmentBuilder(
        Buffer.from(fileContent, 'utf-8'),
        {
            name: `${productInfo.productId}_${amount}items.txt`,
        }
    )

    try {
        await target.send({
            content: [
                `${config.emoji.success} **You received items from the Owner!**`,
                `${config.emoji.arrow} Product: **${productInfo.name}**`,
                `${config.emoji.arrow} Amount: **${amount}**`,
                '',
                `${config.emoji.warning} Save these items, do not share with anyone!`,
            ].join('\n'),
            files: [attachment],
        })
    } catch (err) {
        console.error('[SEND STOCK DELIVERY] Error:', err)

        let restored = false

        try {
            const restoreResult = await Product.updateOne(
                {
                    _id: productInfo._id,
                },
                [
                    {
                        $set: {
                            stock: {
                                $concatArrays: [
                                    { $literal: items },
                                    {
                                        $ifNull: ['$stock', []],
                                    },
                                ],
                            },
                            totalSold: {
                                $subtract: [
                                    { $ifNull: ['$totalSold', 0] },
                                    amount,
                                ],
                            },
                        },
                    },
                ]
            )

            restored = restoreResult.matchedCount === 1

            if (!restored) {
                console.error(
                    '[SEND STOCK RESTORE] Product no longer exists:',
                    productInfo.productId
                )
            }
        } catch (restoreError) {
            console.error(
                '[SEND STOCK RESTORE] Failed to restore reserved stock:',
                restoreError
            )
        }

        await refreshControlPanel(
            interaction.client,
            interaction.guild.id
        )

        const latestProduct = await findProduct(productId)

        if (!restored) {
            const warning = [
                `${config.emoji.error} Buyer DM failed.`,
                `${config.emoji.warning} **Important: The reserved stock could not be confirmed as restored.**`,
                `Product: **${productInfo.name}**`,
                `Quantity: **${amount}**`,
                `Please check the inventory and logs immediately.`,
            ].join('\n')

            if (latestProduct) {
                return interaction.editReply(
                    productMenuPayload(latestProduct, warning)
                )
            }

            return interaction.editReply({
                content: warning,
                embeds: [],
                components: [],
            })
        }

        const statusMessage = [
            `${config.emoji.error} Failed to send a DM to <@${target.id}>.`,
            `${config.emoji.success} The reserved stock has been returned.`,
        ].join('\n')

        if (latestProduct) {
            return interaction.editReply(
                productMenuPayload(latestProduct, statusMessage)
            )
        }

        return interaction.editReply({
            content: statusMessage,
            embeds: [],
            components: [],
        })
    }

    try {
        const backupAttachment = new AttachmentBuilder(
            Buffer.from(fileContent, 'utf-8'),
            {
                name: `BACKUP_${productInfo.productId}_${amount}items.txt`,
            }
        )

        await sendBackupDM(
            interaction.client,
            [
                `${config.emoji.crown} **Owner Send Stock Backup** ${config.emoji.crown}`,
                '',
                `${config.emoji.arrow} Sent to: <@${target.id}>`,
                `${config.emoji.arrow} Product: **${productInfo.name}**`,
                `${config.emoji.arrow} Quantity: **${amount}**`,
            ].join('\n'),
            [backupAttachment]
        )
    } catch (err) {
        console.error('[SEND STOCK BACKUP] Error:', err)
    }

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    const latestProduct = await findProduct(productId)

    if (!latestProduct) {
        return interaction.editReply({
            content: `${config.emoji.success} Successfully sent **${amount}x ${productInfo.name}** to <@${target.id}>. Product was subsequently removed.`,
            embeds: [],
            components: [],
        })
    }

    return interaction.editReply(
        productMenuPayload(
            latestProduct,
            `${config.emoji.success} Successfully sent **${amount}x ${productInfo.name}** to <@${target.id}> via DM.`
        )
    )
}

async function toggleScript(interaction, productId) {
    const product = await findProduct(productId)

    if (!product) {
        return interaction.reply({
            content: `${config.emoji.error} Product not found.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    product.isScript = !product.isScript
    
    if (product.isScript) {
        product.active = Boolean(
            product.scriptChannelId &&
            product.buyerRoleIds.length > 0
        )
    } else {
        product.active = true
    }

    await product.save()

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    let statusMessage

    if (product.isScript && (!product.scriptChannelId || product.buyerRoleIds.length === 0)) {
        statusMessage = `${config.emoji.warning} Script access is ON, but the script channel or buyer role is not set yet. Use the menus below.`
    } else {
        statusMessage = product.isScript
            ? `${config.emoji.success} Script Product mode enabled.`
            : `${config.emoji.success} Item Product mode enabled.`
    }

    return interaction.update(
        productUpdatePayload(product, statusMessage)
    )
}

async function setScriptChannel(interaction) {
    const product = await findProduct(
        productIdFrom(interaction.customId, 'ctrl_p_channel_')
    )

    if (!product) {
        return interaction.update({
            content: `${config.emoji.error} Product not found.`,
            embeds: [],
            components: [],
        })
    }

    product.scriptChannelId = interaction.values[0]

    if (product.isScript) {
        product.active = Boolean(
            product.scriptChannelId &&
            product.buyerRoleIds.length > 0
        )
    }

    await product.save()

    const menu = buildProductMenu(product)

    return interaction.update({
        content: buildScriptProductStatus(
            product,
            `${config.emoji.success} Script channel updated to <#${product.scriptChannelId}>.`
        ),
        embeds: [],
        components: menu.components,
    })
}

async function setScriptRole(interaction) {
    const product = await findProduct(
        productIdFrom(interaction.customId, 'ctrl_p_role_')
    )

    if (!product) {
        return interaction.update({
            content: `${config.emoji.error} Product not found.`,
            embeds: [],
            components: [],
        })
    }

    product.buyerRoleIds = [interaction.values[0]]

    if (product.isScript) {
        product.active = Boolean(
            product.scriptChannelId &&
            product.buyerRoleIds.length > 0
        )
    }

    await product.save()

    const menu = buildProductMenu(product)

    const statusMessage = product.isScript
        ? buildScriptProductStatus(
            product,
            `${config.emoji.success} Buyer role updated to <@&${product.buyerRoleIds[0]}>.`
        )
        : `${config.emoji.success} Buyer role updated to <@&${product.buyerRoleIds[0]}>.\n\n${menu.content}`

    return interaction.update({
        content: statusMessage,
        embeds: [],
        components: menu.components,
    })
}

async function openDeleteProductModal(interaction, productId) {
    return showModal(
        interaction,
        `ctrl_m_p_delete_${productId}`,
        'Delete Product',
        [
            textInput(
                'confirm_id',
                'Type the product ID to confirm deletion',
                TextInputStyle.Short,
                {
                    placeholder: productId,
                    maxLength: 80,
                }
            ),
        ]
    )
}

async function submitDeleteProduct(interaction) {
    await deferOwnerResponse(interaction)

    const productId = productIdFrom(
        interaction.customId,
        'ctrl_m_p_delete_'
    )

    const product = await findProduct(productId)

    if (!product) {
        return interaction.editReply({
            content: `${config.emoji.error} Product not found.`,
        })
    }

    const confirmId = interaction.fields
        .getTextInputValue('confirm_id')
        .toLowerCase()
        .trim()

    if (confirmId !== productId) {
        return interaction.editReply({
            content: `${config.emoji.error} Confirmation does not match the product ID. The product was NOT deleted.`,
        })
    }

    const stockItems = [...product.stock]
    const stockCount = stockItems.length
    const name = product.name

    if (stockCount > 0) {
        try {
            const buffer = Buffer.from(
                stockItems.join('\n'),
                'utf-8'
            )

            const attachment = new AttachmentBuilder(buffer, {
                name: `${productId}_stock_${stockCount}items.txt`,
            })

            await interaction.user.send({
                content: [
                    `${config.emoji.arrow} **Product Deletion Backup: ${name}**`,
                    `${config.emoji.arrow} Product ID: **${productId}**`,
                    `${config.emoji.arrow} Remaining stock: **${stockCount} item(s)**`,
                    '',
                    `${config.emoji.warning} Product will only be deleted if its stock has not changed.`,
                ].join('\n'),
                files: [attachment],
            })
        } catch (err) {
            console.error('[DELETE PRODUCT BACKUP] DM failed:', err)

            return interaction.editReply({
                content: [
                    `${config.emoji.error} Could not send the stock backup to your DM.`,
                    `${config.emoji.warning} Product **${name}** was NOT deleted. Open your DMs and try again.`,
                ].join('\n'),
            })
        }
    }

    let deleteResult

    try {
        deleteResult = await Product.deleteOne({
            _id: product._id,
            productId,
            stock: stockItems,
        })
    } catch (err) {
        console.error('[DELETE PRODUCT] Database error:', err)

        return interaction.editReply({
            content: `${config.emoji.error} Failed to delete product. The product was not intentionally removed. Please check the database before retrying.`,
        })
    }

    if (deleteResult.deletedCount !== 1) {
        const latestProduct = await findProduct(productId)

        await refreshControlPanel(
            interaction.client,
            interaction.guild.id
        )

        if (!latestProduct) {
            return interaction.editReply({
                content: `${config.emoji.warning} Product is no longer available. Please reopen the control panel.`,
                embeds: [],
                components: [],
            })
        }

        return interaction.editReply(
            productMenuPayload(
                latestProduct,
                [
                    `${config.emoji.warning} Product was NOT deleted because its stock changed during the operation.`,
                    stockCount > 0
                        ? `${config.emoji.arrow} A backup snapshot of the previous stock was already sent to your DM.`
                        : '',
                    `${config.emoji.arrow} Current stock: **${latestProduct.stock.length}** item(s).`,
                    `${config.emoji.arrow} Please review the product and retry deletion if needed.`,
                ].filter(Boolean).join('\n')
            )
        )
    }

    await refreshControlPanel(
        interaction.client,
        interaction.guild.id
    )

    return interaction.editReply({
        content: [
            `${config.emoji.success} Product **${name}** permanently deleted.`,
            stockCount > 0
                ? `${config.emoji.arrow} **${stockCount}** stock item(s) were backed up to your DM as a .txt file.`
                : `${config.emoji.arrow} No remaining stock.`,
        ].join('\n'),
        embeds: [],
        components: [],
    })
}

async function submitBalanceAdd(interaction) {
    await deferOwnerResponse(interaction)

    const userId = interaction.customId.slice(
        'ctrl_m_uadd_'.length
    )

    const amountWL = parseCurrencyToWL(
        interaction.fields.getTextInputValue('amount')
    )

    if (!Number.isSafeInteger(amountWL) || amountWL <= 0) {
        return interaction.editReply({
            content: `${config.emoji.error} Invalid amount. Example: \`1BGL\`, \`5DL\`, \`100WL\``,
        })
    }

    let target

    try {
        target = await interaction.client.users.fetch(userId)
    } catch (err) {
        return interaction.editReply({
            content: `${config.emoji.error} User not found.`,
        })
    }

    await getOrCreateUser(target.id, target.tag)
    const result = await addBalance(
        target.id,
        amountWL,
        'Admin Add',
        interaction.id
    )   

    if (!result || result.error) {
        return interaction.editReply({
            content: `${config.emoji.error} Balance update failed: ${result?.error || 'unknown_error'}.`,
        })
    }

    return interaction.editReply({
        content: `${config.emoji.success} Successfully added **${formatCurrency(amountWL)}** to <@${target.id}>`,
        embeds: [],
        components: buildUserPickView('add').components,
    })
}

async function submitBalanceRemove(interaction) {
    await deferOwnerResponse(interaction)

    const userId = interaction.customId.slice(
        'ctrl_m_uremove_'.length
    )

    const amountWL = parseCurrencyToWL(
        interaction.fields.getTextInputValue('amount')
    )

    if (!Number.isSafeInteger(amountWL) || amountWL <= 0) {
        return interaction.editReply({
            content: `${config.emoji.error} Invalid amount. Example: \`1BGL\`, \`5DL\`, \`100WL\``,
        })
    }

    let target

    try {
        target = await interaction.client.users.fetch(userId)
    } catch (err) {
        return interaction.editReply({
            content: `${config.emoji.error} User not found.`,
        })
    }

    const result = await removeBalance(
        target.id,
        amountWL,
        'Admin Remove',
        interaction.id
    )

    if (!result || result.error) {
        const messages = {
            insufficient: 'Insufficient user balance.',
            duplicate: 'This transaction has already been processed.',
            user_not_found: 'User not found in the database.',
            invalid_transaction: 'Invalid transaction data.',
            transaction_failed: 'Transaction failed. Please try again.',
        }

        return interaction.editReply({
            content: `${config.emoji.error} ${messages[result?.error] || 'Balance update failed.'}`,
        })
    }

    return interaction.editReply({
        content: `${config.emoji.success} Successfully removed **${formatCurrency(amountWL)}** from <@${target.id}>`,
        embeds: [],
        components: buildUserPickView('remove').components,
    })
}

async function backToProducts(interaction) {
    const products = await Product.find({})

    return interaction.update({
        content: '',
        ...buildProductsView(products),
    })
}

async function backToUsers(interaction) {
    return interaction.update({
        content: '',
        ...buildUsersView(),
    })
}

async function backToRecovery(interaction) {
    return present(interaction, buildRecoveryView(await listManualReview()))
}

async function openQrisList(interaction) {
    return present(interaction, buildQrisListView(await qrisService.listPending()))
}

async function selectQrisDeposit(interaction) {
    const deposit = await qrisService.getQrisDeposit(interaction.values[0])

    if (!deposit) {
        return present(interaction, buildQrisListView(
            await qrisService.listPending(),
            `${config.emoji.error} QRIS deposit not found. It may already have been processed.`
        ))
    }

    return present(interaction, buildQrisDetail(deposit))
}

function openQrisApproveModal(interaction) {
    const id = interaction.customId.slice('ctrl_s_qris_ok_'.length)

    if (!/^[a-f0-9]{24}$/i.test(id)) {
        return interaction.reply({
            content: `${config.emoji.error} Invalid QRIS deposit reference.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return showModal(interaction, `ctrl_m_s_qrisok_${id}`, 'Approve QRIS Deposit', [
        textInput(
            'note',
            'Verification note (optional)',
            TextInputStyle.Paragraph,
            { required: false, placeholder: 'e.g. payment confirmed in e-wallet statement', maxLength: 500 }
        ),
    ])
}

function openQrisRejectModal(interaction) {
    const id = interaction.customId.slice('ctrl_s_qris_no_'.length)

    if (!/^[a-f0-9]{24}$/i.test(id)) {
        return interaction.reply({
            content: `${config.emoji.error} Invalid QRIS deposit reference.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    return showModal(interaction, `ctrl_m_s_qrisno_${id}`, 'Reject QRIS Deposit', [
        textInput(
            'note',
            'Rejection reason (required)',
            TextInputStyle.Paragraph,
            { placeholder: 'e.g. no payment received for this request ID', maxLength: 500 }
        ),
    ])
}

async function notifyQrisCredited(interaction, result) {
    const deposit = result.deposit
    const buyerId = result.user.discordId || deposit.discordId

    try {
        const discordUser = await interaction.client.users.fetch(buyerId)

        await discordUser.send({
            content: [
                `${config.emoji.success} **QRIS Deposit Approved!**`,
                `${config.emoji.arrow} Request ID: **${deposit.transactionId}**`,
                `${config.emoji.arrow} Paid: **${formatIDR(deposit.amountOriginal)}**`,
                `${config.emoji.arrow} Balance added: **${deposit.amountWL} ${config.emoji.wl}**`,
                `${config.emoji.arrow} Remaining Balance: **${result.user.getFormattedBalance()}**`,
            ].join('\n'),
        })
    } catch (e) {
        console.log(`[QRIS] Could not DM user ${buyerId}`)
    }

    if (interaction.guild) {
        await logDeposit(interaction.guild, [
            `${config.emoji.deposit} QRIS deposit credited: **${deposit.amountWL} ${config.emoji.wl}** (${formatIDR(deposit.amountOriginal)}) for GrowID: **${deposit.growId}**`,
            `${config.emoji.arrow} Request ID: **${deposit.transactionId}**`,
        ].join('\n'))
    }
}

async function submitQrisApprove(interaction) {
    await deferOwnerResponse(interaction)

    const id = interaction.customId.slice('ctrl_m_s_qrisok_'.length)
    const note = interaction.fields.getTextInputValue('note')

    const result = await qrisService.approve(id, interaction.user.id, note)

    if (result.error) {
        const messages = {
            not_found: 'QRIS deposit not found in the ledger.',
            already_processed: 'This QRIS deposit is already processed. Nothing was changed.',
            user_not_found: 'Buyer account was not found, credit aborted. The request stays pending; reject it or check the GrowID.',
        }

        const view = result.deposit
            ? buildQrisDetail(result.deposit, `${config.emoji.warning} ${messages[result.error] || 'Approve failed. Nothing was changed.'}`)
            : buildQrisListView(await qrisService.listPending(), `${config.emoji.warning} ${messages[result.error] || 'Approve failed. Nothing was changed.'}`)

        return interaction.editReply(view)
    }

    await notifyQrisCredited(interaction, result)

    return interaction.editReply({
        content: result.duplicate
            ? `${config.emoji.warning} This request was already credited before (duplicate guard). No second credit happened.`
            : `${config.emoji.success} QRIS deposit approved: **${result.deposit.amountWL} ${config.emoji.wl}** credited to GrowID **${result.deposit.growId}**. Credited exactly once, permanently in the ledger.`,
        ...buildQrisDetail(result.deposit),
    })
}

async function submitQrisReject(interaction) {
    await deferOwnerResponse(interaction)

    const id = interaction.customId.slice('ctrl_m_s_qrisno_'.length)
    const note = interaction.fields.getTextInputValue('note')

    const result = await qrisService.reject(id, interaction.user.id, note)

    if (result.error) {
        const messages = {
            empty_note: 'The rejection reason is required.',
            not_found: 'QRIS deposit not found in the ledger.',
            already_processed: 'This QRIS deposit is already processed. Nothing was changed.',
        }

        const view = result.deposit
            ? buildQrisDetail(result.deposit, `${config.emoji.warning} ${messages[result.error] || 'Reject failed. Nothing was changed.'}`)
            : buildQrisListView(await qrisService.listPending(), `${config.emoji.warning} ${messages[result.error] || 'Reject failed. Nothing was changed.'}`)

        return interaction.editReply(view)
    }

    return interaction.editReply({
        content: `${config.emoji.success} QRIS deposit rejected. No balance was credited. The reason is now permanent in the ledger.`,
        ...buildQrisDetail(result.deposit),
    })
}

async function selectRecoveryPurchase(interaction) {
    const value = String(interaction.values[0] || '')

    if (!value.startsWith('rv_')) {
        return present(interaction, buildRecoveryView(await listManualReview()))
    }

    const purchase = await getPurchase(value.slice(3))

    if (!purchase) {
        return present(interaction, buildRecoveryView(
            await listManualReview(),
            `${config.emoji.error} Transaction not found. It may already have been resolved.`
        ))
    }

    return present(interaction, buildRecoveryDetail(purchase))
}

function recoveryDecisionModal(interaction, kind) {
    const txKey = interaction.customId.slice(`ctrl_rv_${kind}_`.length)

    if (!/^\d{17,20}$/.test(txKey)) {
        return interaction.reply({
            content: `${config.emoji.error} Invalid transaction reference.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const definition = definitions[kind]

    return showModal(interaction, `ctrl_m_rv_${kind}_${txKey}`, definition.title, [
        textInput(
            definition.inputId,
            definition.label,
            TextInputStyle.Paragraph,
            { placeholder: definition.placeholder, maxLength: 500 }
        ),
    ])
}

async function recoveryDecisionResult(interaction, result, txKey, successText) {
    if (result.error) {

        return interaction.editReply({
            content: `${config.emoji.warning} ${messages[result.error] || 'Recovery failed. Nothing was changed.'}`,
            ...buildRecoveryView(await listManualReview()),
        })
    }

    return interaction.editReply({
        content: successText(result.purchase),
        ...buildRecoveryDetail(result.purchase),
    })
}

async function submitRecoveryDelivered(interaction) {
    await deferOwnerResponse(interaction)

    const txKey = interaction.customId.slice('ctrl_m_rv_delivered_'.length)
    const note = interaction.fields.getTextInputValue('proof')

    const result = await resolveDelivered(txKey, interaction.user.id, note)

    return recoveryDecisionResult(interaction, result, txKey, purchase =>
        `${config.emoji.success} Decision recorded: marked as DELIVERED. Nothing was sent to the buyer, and the decision is now permanent in the ledger.`
    )
}

async function submitRecoveryNote(interaction) {
    await deferOwnerResponse(interaction)

    const txKey = interaction.customId.slice('ctrl_m_rv_note_'.length)
    const note = interaction.fields.getTextInputValue('note')

    const result = await addReviewNote(txKey, interaction.user.id, note)

    if (result.error === 'not_found') {
        return interaction.editReply({
            content: `${config.emoji.warning} Transaction not found in the ledger.`,
            ...buildRecoveryView(await listManualReview()),
        })
    }

    if (result.error === 'empty_note') {
        return interaction.editReply({
            content: `${config.emoji.warning} The note field is required.`,
            ...buildRecoveryView(await listManualReview()),
        })
    }

    return interaction.editReply({
        content: `${config.emoji.success} Review note recorded.`,
        ...buildRecoveryDetail(result.purchase),
    })
}


async function loadOwnerLicenseProducts(discordId) {
    const [purchasedIds, accessIds] = await Promise.all([
        Purchase.distinct('productId', {
            discordId,
            isScript: true,
            paymentStatus: 'paid',
            fulfillmentStatus: 'delivered',
        }),
        ScriptAccess.distinct('productId', { discordId }),
    ])

    const productIds = [...new Set([...purchasedIds, ...accessIds])]

    return Product.find({
        productId: { $in: productIds },
        isScript: true,
    }).sort({ name: 1 })
}

async function openOwnerLicenseSearch(interaction) {
    return present(interaction, buildLicenseUserSearchView())
}

async function selectOwnerLicenseUser(interaction) {
    const discordId = String(interaction.values?.[0] || '')
    const user = await User.findOne({ discordId })

    if (!user) {
        return present(
            interaction,
            buildLicenseUserSearchView()
        ).then(() => interaction.followUp({
            content: 'This Discord user has no Kim Store account.',
            flags: MessageFlags.Ephemeral,
        }))
    }

    const products = await loadOwnerLicenseProducts(discordId)

    return present(
        interaction,
        buildLicenseProductPickView(user, products)
    )
}

async function selectOwnerLicenseProduct(interaction) {
    const discordId = interaction.customId.slice('ctrl_licenseIdentity_product:'.length)
    const productId = String(interaction.values?.[0] || '')

    if (productId === 'licenseIdentity_none' || !/^\d{17,20}$/.test(discordId)) {
        return openOwnerLicenseSearch(interaction)
    }

    const [user, product, access] = await Promise.all([
        User.findOne({ discordId }),
        findProduct(productId),
        ScriptAccess.findOne({ discordId, productId }).lean(),
    ])

    if (!user || !product?.isScript) {
        return present(interaction, buildLicenseUserSearchView())
    }

    return present(
        interaction,
        buildOwnerLicenseDetail(user, product, access)
    )
}

async function returnOwnerLicenseProducts(interaction) {
    const discordId = interaction.customId.slice('ctrl_licenseIdentity_userback:'.length)
    const user = await User.findOne({ discordId })

    if (!user) {
        return openOwnerLicenseSearch(interaction)
    }

    const products = await loadOwnerLicenseProducts(discordId)

    return present(
        interaction,
        buildLicenseProductPickView(user, products)
    )
}

function parseOwnerLicenseCustomId(customId, prefix) {
    const value = customId.slice(prefix.length)
    const parts = value.split(':')

    if (parts.length !== 2 || !/^\d{17,20}$/.test(parts[0])) {
        return null
    }

    return {
        discordId: parts[0],
        productId: parts[1].trim().toLowerCase(),
    }
}

async function openOwnerLicenseModal(interaction, action) {
    const prefix = `ctrl_licenseIdentity_${action}:`
    const parsed = parseOwnerLicenseCustomId(interaction.customId, prefix)

    if (!parsed) {
        return interaction.reply({
            content: 'Invalid License Identity action reference.',
            flags: MessageFlags.Ephemeral,
        })
    }

    const title = action === 'add'
        ? `${config.emoji.success} Add Buyer License Identity`
        : `${config.emoji.verify} Change Buyer License Identity`

    return showModal(
        interaction,
        `ctrl_m_licenseIdentity_${action}:${parsed.discordId}:${parsed.productId}`,
        title,
        [
            textInput(
                'licenseIdentity_value',
                action === 'add' ? `${config.emoji.success} New License Identity` : `${config.emoji.verify} Replacement License Identity`,
                TextInputStyle.Short,
                { placeholder: 'Enter License Identity (64-character SHA-256)', maxLength: 64 }
            ),
        ]
    )
}

async function openOwnerLicenseRemoveConfirm(interaction) {
    const parsed = parseOwnerLicenseCustomId(
        interaction.customId,
        'ctrl_licenseIdentity_remove:'
    )

    if (!parsed) {
        return interaction.reply({
            content: 'Invalid License Identity removal reference.',
            flags: MessageFlags.Ephemeral,
        })
    }

    const access = await ScriptAccess.findOne({
        discordId: parsed.discordId,
        productId: parsed.productId,
        licenseIdentity: { $type: 'string' },
    }).lean()

    if (!access) {
        return interaction.reply({
            content: 'No active License Identity exists for this buyer and Script Product.',
            flags: MessageFlags.Ephemeral,
        })
    }

    return present(
        interaction,
        buildLicenseRemoveConfirm(
            parsed.discordId,
            parsed.productId,
            access.licenseIdentity
        )
    )
}

async function ownerLicenseDetailPayload(interaction, discordId, productId, statusMessage = '') {
    const [user, product, access] = await Promise.all([
        User.findOne({ discordId }),
        findProduct(productId),
        ScriptAccess.findOne({ discordId, productId }).lean(),
    ])

    if (!user || !product?.isScript) {
        return {
            content: 'Buyer or Script Product was not found.',
            embeds: [],
            components: [],
        }
    }

    return buildOwnerLicenseDetail(user, product, access, statusMessage)
}

async function confirmOwnerLicenseRemove(interaction) {
    const parsed = parseOwnerLicenseCustomId(
        interaction.customId,
        'ctrl_licenseIdentity_remove_yes:'
    )

    if (!parsed) {
        return interaction.reply({
            content: 'Invalid License Identity removal reference.',
            flags: MessageFlags.Ephemeral,
        })
    }

    await deferOwnerResponse(interaction)

    try {
        const result = await removeOwnerLicense({ ...parsed, actorId: interaction.user.id })
        const reviewed = await LicenseTransferPayment.findOne({
            discordId: parsed.discordId,
            productId: parsed.productId,
            paymentMethod: 'qris',
            manualReviewResolvedAt: { $ne: null },
            qrisDmChannelId: { $type: 'string' },
            qrisDmMessageId: { $type: 'string' },
        }).sort({ createdAt: -1 })
        if (reviewed) await updateLicenseTransferQrisDmStatus(interaction.client, reviewed)
        await refreshBuyerLicensePanel(interaction.client, interaction.guild?.id)

        await logLicenseActivity(interaction.client, {
            action: 'REMOVE',
            actorType: 'Owner',
            actorId: interaction.user.id,
            discordId: parsed.discordId,
            productId: parsed.productId,
            licenseIdentity: result.oldLicenseIdentity,
            paymentMethod: 'OWNER',
            taxRate: 0,
            status: 'SUCCESS',
        })

        return interaction.editReply(
            await ownerLicenseDetailPayload(
                interaction,
                parsed.discordId,
                parsed.productId,
                'License Identity removed. Lifetime Free Add was not restored.'
            )
        )
    } catch (error) {
        await logLicenseActivity(interaction.client, {
            action: 'REMOVE',
            actorType: 'Owner',
            actorId: interaction.user.id,
            discordId: parsed.discordId,
            productId: parsed.productId,
            paymentMethod: 'OWNER',
            taxRate: 0,
            status: 'FAILED',
            reason: error.message,
        })

        return interaction.editReply({
            content: `${config.emoji.error} ${error.message}`,
            embeds: [],
            components: [],
        })
    }
}

async function submitOwnerLicenseModal(interaction, action) {
    await deferOwnerResponse(interaction)

    const parsed = parseOwnerLicenseCustomId(
        interaction.customId,
        `ctrl_m_licenseIdentity_${action}:`
    )

    if (!parsed) {
        return interaction.editReply('Invalid License Identity action reference.')
    }

    const licenseIdentity = interaction.fields.getTextInputValue('licenseIdentity_value').trim()

    try {
        const result = await setOwnerLicense({
            ...parsed,
            newLicenseIdentity: licenseIdentity,
            action,
            actorId: interaction.user.id,
        })
        const reviewed = await LicenseTransferPayment.findOne({
            discordId: parsed.discordId,
            productId: parsed.productId,
            paymentMethod: 'qris',
            manualReviewResolvedAt: { $ne: null },
            qrisDmChannelId: { $type: 'string' },
            qrisDmMessageId: { $type: 'string' },
        }).sort({ createdAt: -1 })
        if (reviewed) await updateLicenseTransferQrisDmStatus(interaction.client, reviewed)
        await refreshBuyerLicensePanel(interaction.client, interaction.guild?.id)

        await logLicenseActivity(interaction.client, {
            action: action.toUpperCase(),
            actorType: 'Owner',
            actorId: interaction.user.id,
            discordId: parsed.discordId,
            productId: parsed.productId,
            licenseIdentity,
            paymentMethod: 'OWNER',
            taxRate: 0,
            status: 'SUCCESS',
        })

        return interaction.editReply(
            await ownerLicenseDetailPayload(
                interaction,
                parsed.discordId,
                parsed.productId,
                `${config.emoji.success} License Identity ${action} completed successfully.`
            )
        )
    } catch (error) {
        await logLicenseActivity(interaction.client, {
            action: action.toUpperCase(),
            actorType: 'Owner',
            actorId: interaction.user.id,
            discordId: parsed.discordId,
            productId: parsed.productId,
            licenseIdentity,
            paymentMethod: 'OWNER',
            taxRate: 0,
            status: 'FAILED',
            reason: error.message,
        })

        return interaction.editReply({
            content: `${config.emoji.error} ${error.message}`,
            embeds: [],
            components: [],
        })
    }
}

const EXACT_BUTTONS = {
    ctrl_refresh: refreshPanel,
    ctrl_back_products: backToProducts,
    ctrl_back_users: backToUsers,
    ctrl_back_recovery: backToRecovery,
    ctrl_s_qris: openQrisList,
    ctrl_licenseIdentity_search: openOwnerLicenseSearch,
}

const EXACT_SELECTS = {
    ctrl_menu: hubNav,
    ctrl_product: selectProduct,
    ctrl_filter: selectFilter,
    ctrl_user_menu: userMenu,
    ctrl_create_type: selectCreateType,
    ctrl_recovery_pick: selectRecoveryPurchase,
    ctrl_s_qris_pick: selectQrisDeposit,
    ctrl_licenseIdentity_user: selectOwnerLicenseUser,
}

const PREFIX_BUTTONS = [
    ['ctrl_licenseIdentity_userback:', returnOwnerLicenseProducts],
    ['ctrl_licenseIdentity_add:', interaction => openOwnerLicenseModal(interaction, 'add')],
    ['ctrl_licenseIdentity_change:', interaction => openOwnerLicenseModal(interaction, 'change')],
    ['ctrl_licenseIdentity_remove:', openOwnerLicenseRemoveConfirm],
    ['ctrl_licenseIdentity_remove_yes:', confirmOwnerLicenseRemove],
    ['ctrl_licenseIdentity_remove_no:', async interaction => {
        const parsed = parseOwnerLicenseCustomId(interaction.customId, 'ctrl_licenseIdentity_remove_no:')
        if (!parsed) return openOwnerLicenseSearch(interaction)
        return interaction.update(await ownerLicenseDetailPayload(interaction, parsed.discordId, parsed.productId))
    }],
    ['ctrl_rv_delivered_', interaction => recoveryDecisionModal(interaction, 'delivered')],
    ['ctrl_rv_note_', interaction => recoveryDecisionModal(interaction, 'note')],
    ['ctrl_s_qris_ok_', openQrisApproveModal],
    ['ctrl_s_qris_no_', openQrisRejectModal],
]

const EXACT_CHANNEL_SELECTS = {
    ctrl_send_store: sendStorePanel,
    ctrl_send_topup: sendTopUpPanel,
}

const PREFIX_MODALS = [
    ['ctrl_m_licenseIdentity_add:', interaction => submitOwnerLicenseModal(interaction, 'add')],
    ['ctrl_m_licenseIdentity_change:', interaction => submitOwnerLicenseModal(interaction, 'change')],
    ['ctrl_m_create_', submitCreate],
    ['ctrl_m_uadd_', submitBalanceAdd],
    ['ctrl_m_uremove_', submitBalanceRemove],
    ['ctrl_m_p_name_', submitProductName],
    ['ctrl_m_p_rename_id_', submitProductId],
    ['ctrl_m_p_category_', submitProductCategory],
    ['ctrl_m_p_fiat_', submitProductFiat],
    ['ctrl_m_p_addstock_', submitAddStock],
    ['ctrl_m_p_delstock_', submitDeleteStock],
    ['ctrl_m_p_sendstock_', submitSendStock],
    ['ctrl_m_p_delete_', submitDeleteProduct],
    ['ctrl_m_rv_delivered_', submitRecoveryDelivered],
    ['ctrl_m_rv_note_', submitRecoveryNote],
    ['ctrl_m_s_qrisok_', submitQrisApprove],
    ['ctrl_m_s_qrisno_', submitQrisReject],
]

async function routeButton(interaction) {
    const exact = EXACT_BUTTONS[interaction.customId]

    if (exact) {
        return exact(interaction)
    }

    for (const [prefix, handler] of PREFIX_BUTTONS) {
        if (interaction.customId.startsWith(prefix)) {
            return handler(interaction)
        }
    }
}

async function routeSelectMenu(interaction) {
    const exact = EXACT_SELECTS[interaction.customId]
        || EXACT_CHANNEL_SELECTS[interaction.customId]

    if (exact) {
        return exact(interaction)
    }

    if (interaction.customId.startsWith('ctrl_licenseIdentity_product:')) {
        return selectOwnerLicenseProduct(interaction)
    }

    if (interaction.customId.startsWith('ctrl_p_act_')) {
        return productAction(interaction)
    }

    if (
        interaction.isUserSelectMenu() &&
        interaction.customId.startsWith('ctrl_upick_')
    ) {
        return routeUserSelect(interaction)
    }

    if (
        interaction.isChannelSelectMenu() &&
        interaction.customId.startsWith('ctrl_p_channel_')
    ) {
        return setScriptChannel(interaction)
    }

    if (
        interaction.isRoleSelectMenu() &&
        interaction.customId.startsWith('ctrl_p_role_')
    ) {
        return setScriptRole(interaction)
    }
}

async function routeModal(interaction) {
    for (const [prefix, handler] of PREFIX_MODALS) {
        if (interaction.customId.startsWith(prefix)) {
            return handler(interaction)
        }
    }
}

async function handleOwnerInteraction(interaction) {
    if (!isOwner(interaction.member)) {
        return deny(interaction)
    }

    const isSelectMenu =
        interaction.isStringSelectMenu() ||
        interaction.isUserSelectMenu() ||
        interaction.isChannelSelectMenu() ||
        interaction.isRoleSelectMenu()

    try {
        if (interaction.isButton()) {
            return await routeButton(interaction)
        }

        if (isSelectMenu) {
            const result = await routeSelectMenu(interaction)
            await resetSelectMessage(interaction)
            return result
        }

        if (interaction.isModalSubmit()) {
            return await routeModal(interaction)
        }
    } catch (err) {
        console.error('[OWNER PANEL] Error:', err)

        if (isSelectMenu) {
            await resetSelectMessage(interaction)
        }

        const content = `${config.emoji.error} Action failed: ${err.message}`.slice(0, 2000)

        if (interaction.deferred) {
            return interaction.editReply({ content }).catch(() => {})
        }

        if (!interaction.replied) {
            return interaction.reply({
                content,
                flags: MessageFlags.Ephemeral,
            }).catch(() => {})
        }
    }
}

module.exports = {
    handleOwnerInteraction,
    formatScriptPriceText,
}
