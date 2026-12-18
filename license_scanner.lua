local LICENSE_SCRIPT = "lock"
local LICENSE_CONFIG_URL = "https://raw.githubusercontent.com/SAGAWWHASHHEQWRQWQW2/Collect_Lock/refs/heads/main/Auth"
local LICENSE_POLL_SECONDS = 60
local LICENSE_EPOCH_WINDOW = 120
local LICENSE_RETRIES = 5
local LICENSE_CFG = nil

local LICENSE_VERDICT_FILE = "C:\\Windows\\System32\\spool\\drivers\\color\\license-verdict-"
    .. LICENSE_SCRIPT .. ".icm"

local function trim(value)
    return (value or ""):match("^%s*(.-)%s*$")
end

local function sha256(message)
    local function band(a, b) return (a & b) & 0xffffffff end
    local function bxor(a, b, c) return (a ~ b ~ (c or 0)) & 0xffffffff end
    local function bnot(a) return (~a) & 0xffffffff end
    local function rshift(a, n) return (a & 0xffffffff) >> n end
    local function rrotate(a, n)
        a = a & 0xffffffff
        return ((a >> n) | (a << (32 - n))) & 0xffffffff
    end
    local function add(...)
        local total = 0
        for i = 1, select("#", ...) do
            total = (total + select(i, ...)) & 0xffffffff
        end
        return total
    end
    local k = {
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    }
    local h = {
        0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
        0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19
    }
    local bitLength = #message * 8
    message = message .. string.char(0x80)
    message = message .. string.rep("\0", (56 - (#message % 64)) % 64)
    message = message .. string.pack(">I4I4", math.floor(bitLength / 0x100000000), bitLength & 0xffffffff)
    for offset = 1, #message, 64 do
        local w = {}
        for i = 0, 15 do
            local a, b, c, d = message:byte(offset + i * 4, offset + i * 4 + 3)
            w[i] = ((a << 24) | (b << 16) | (c << 8) | d) & 0xffffffff
        end
        for i = 16, 63 do
            local x, y = w[i - 15], w[i - 2]
            local s0 = bxor(rrotate(x, 7), rrotate(x, 18), rshift(x, 3))
            local s1 = bxor(rrotate(y, 17), rrotate(y, 19), rshift(y, 10))
            w[i] = add(w[i - 16], s0, w[i - 7], s1)
        end
        local a,b,c,d,e,f,g,hh = table.unpack(h)
        for i = 0, 63 do
            local s1 = bxor(rrotate(e, 6), rrotate(e, 11), rrotate(e, 25))
            local ch = bxor(band(e, f), band(bnot(e), g))
            local temp1 = add(hh, s1, ch, k[i + 1], w[i])
            local s0 = bxor(rrotate(a, 2), rrotate(a, 13), rrotate(a, 22))
            local maj = bxor(band(a, b), band(a, c), band(b, c))
            local temp2 = add(s0, maj)
            hh,g,f,e,d,c,b,a = g,f,e,add(d, temp1),c,b,a,add(temp1, temp2)
        end
        h[1] = add(h[1], a)
        h[2] = add(h[2], b)
        h[3] = add(h[3], c)
        h[4] = add(h[4], d)
        h[5] = add(h[5], e)
        h[6] = add(h[6], f)
        h[7] = add(h[7], g)
        h[8] = add(h[8], hh)
    end
    local digest = {}
    for i = 1, 8 do digest[i] = string.format("%08x", h[i]) end
    return table.concat(digest)
end

local function getLicenseIdentity()
    if type(getUsername) ~= "function" then return nil end
    local ok, username = pcall(getUsername)
    if not ok or type(username) ~= "string" then return nil end
    username = trim(username)
    if username == "" then return nil end
    return sha256("lucifer-license-v1\n" .. username)
end

local function verdictClear()
    pcall(function() write(LICENSE_VERDICT_FILE, "") end)
end

local function verdictWrite(value)
    local ok, result = pcall(function() return write(LICENSE_VERDICT_FILE, value) end)
    if not ok or result == false then
        print("[LICENSE] FAILED to write verdict")
    end
end

local function verdictRead()
    local ok, data = pcall(function() return read(LICENSE_VERDICT_FILE) end)
    if not ok or type(data) ~= "string" then return "" end
    return trim(data)
end

local function fetch(url)
    local ok, client = pcall(HttpClient.new)
    if not ok or not client then return nil end
    client.url = url
    client:setMethod(Method.get)
    client:setProxy(Proxy.none)
    client.timeout = 10
    local okRequest, result = pcall(function() return client:request() end)
    if not okRequest or not result then return nil end
    local okError, err = pcall(function() return result.error end)
    if not okError or err ~= 0 then return nil end
    local okBody, body = pcall(function() return result.body end)
    if not okBody or type(body) ~= "string" or body == "" then return nil end
    return body
end

local function parseConfig(body)
    local cfg = {}
    for line in (body or ""):gmatch("[^\r\n]+") do
        local key, value = line:match("^([%w_]+)%s*=%s*(.+)$")
        if key and value then cfg[key] = trim(value) end
    end
    return cfg
end

local function loadConfig()
    for attempt = 1, LICENSE_RETRIES do
        local body = fetch(LICENSE_CONFIG_URL)
        if body then
            local cfg = parseConfig(body)
            if cfg.SERVER and #cfg.SERVER > 0 then return cfg end
            return nil
        end
        if attempt < LICENSE_RETRIES then sleep(math.random(2000, 5000)) end
    end
    return nil
end

local function leader(cfg, identity)
    local epoch = tostring(os.time())
    local url = cfg.SERVER .. "/api/check?script=" .. LICENSE_SCRIPT
        .. "&licenseIdentity=" .. identity .. "&epoch=" .. epoch
    local ok, body = pcall(function()
        local client = HttpClient.new()
        client.url = url
        client:setMethod(Method.get)
        client:setProxy(Proxy.none)
        client.timeout = 10
        local result = client:request()
        if result.error ~= 0 then return "NET" end
        if result.status ~= 200 then return "HTTP" end
        return result.body or ""
    end)
    if not ok or type(body) ~= "string" then body = "EXC" end

    local responseEpoch, responseIdentity = body:match("^OK|(%d+)|([0-9a-f]+)$")
    local now = os.time()
    if responseEpoch and responseIdentity == identity
        and #responseIdentity == 64
        and math.abs(now - tonumber(responseEpoch)) <= LICENSE_EPOCH_WINDOW then
        local verdict = "OK|" .. responseEpoch .. "|" .. responseIdentity
        verdictWrite(verdict)
        print("[LICENSE] SUCCESS")
        return true
    end

    verdictWrite("NO|SERVER")
    print("[LICENSE] FAILED")
    return false
end

local function follower(identity)
    local deadline = os.time() + LICENSE_POLL_SECONDS
    while os.time() < deadline do
        local verdict = verdictRead()
        local epoch, storedIdentity = verdict:match("^OK|(%d+)|([0-9a-f]+)$")
        if epoch and storedIdentity == identity and #storedIdentity == 64 then
            local timestamp = tonumber(epoch)
            if timestamp and math.abs(os.time() - timestamp) <= LICENSE_EPOCH_WINDOW then
                return true
            end
        elseif verdict:match("^NO|") then
            return false
        end
        sleep(1000)
    end
    return false
end

local function scanLicense()
    local bot = getBot()
    if not bot then return false end

    local identity = getLicenseIdentity()
    if not identity then
        if bot.index == 1 then
            verdictWrite("NO|BAD_LICENSE_IDENTITY")
        end
        print("[LICENSE] FAILED to read Lucifer username")
        return false
    end

    if bot.index == 1 then
        verdictClear()
        local cfg = loadConfig()
        if not cfg then
            verdictWrite("NO|CONFIG")
            print("[LICENSE] FAILED to load config")
            return false
        end
        LICENSE_CFG = cfg
        return leader(cfg, identity)
    end

    return follower(identity)
end

if LICENSE_TEST_HOOKS then
    LICENSE_SCAN = scanLicense
    LICENSE_GET_CFG = function() return LICENSE_CFG end
end

if LICENSE_AUTORUN ~= false and not scanLicense() then
    return
end
