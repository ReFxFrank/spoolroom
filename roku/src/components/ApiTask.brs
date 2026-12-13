' ApiTask: pairing, dashboard polling and the registry token.
'
' Contract: docs/tv-api.md in the SPOOLROOM repository.
'   POST /api/tv/pair/start  -> pairCode, pollToken, expiresInSec, intervalMs
'   POST /api/tv/pair/poll   -> status pending | approved (+ token) | expired
'   GET  /api/tv/dashboard   (Authorization: Bearer <token>) -> 200 JSON | 401
'   POST /api/tv/unpair      (Authorization: Bearer <token>) -> best effort
'   GET  /api/tv/pictures/<key> (Authorization: Bearer <token>) -> JPEG of a slot picture
'
' Slot pictures: a Poster can't send the Authorization header, so this task downloads each new
' picture key once (roUrlTransfer.AsyncGetToFile with the header) to tmp:/spoolroom-pic-<key>.jpg
' and adds picture.localUri to the dashboard it publishes; the view points a Poster at that file.
' Keys are content hashes, so a cached file never goes stale. tmp: is emptied when the channel exits.
'
' Never print or log the token, the poll token or request headers.

sub init()
    m.top.functionName = "serveApi"
end sub

sub serveApi()
    m.port = CreateObject("roMessagePort")
    m.top.observeField("command", m.port)
    m.clock = CreateObject("roTimespan")
    m.clock.Mark()
    m.server = ServerUrl()
    m.top.serverLabel = ServerLabel(m.server)
    m.registry = CreateObject("roRegistrySection", "spoolroom")
    ' One token per server, so a dev build pointed at the mock never sends the real token anywhere.
    m.tokenKey = "tvToken " + m.server
    m.token = LoadToken()
    m.failures = 0
    m.pairSession = invalid
    m.mode = ""
    m.nextAt = 0
    ' Picture key -> tmp: path, and key -> clock ms before which a failed download isn't retried.
    m.pictures = {}
    m.pictureRetryAt = {}

    if m.token = ""
        EnterPairing()
    else
        EnterDashboard()
    end if

    while true
        if ClockMs() >= m.nextAt
            if m.mode = "pairing"
                PairingStep()
            else
                DashboardStep()
            end if
        end if
        waitMs = m.nextAt - ClockMs()
        if waitMs < 20 then waitMs = 20
        msg = wait(waitMs, m.port)
        if type(msg) = "roSGNodeEvent" then HandleCommand(msg.getData())
        RebaseClock()
    end while
end sub

' ------------------------------------------------------------------ modes ---

sub EnterPairing()
    m.mode = "pairing"
    m.top.mode = "pairing"
    m.pairSession = invalid
    m.failures = 0
    m.nextAt = ClockMs()
end sub

sub EnterDashboard()
    m.mode = "dashboard"
    m.top.mode = "dashboard"
    m.failures = 0
    m.nextAt = ClockMs()
end sub

sub HandleCommand(command as dynamic)
    if not IsStringValue(command) then return
    if command = "refresh"
        m.nextAt = ClockMs()
    else if command = "unpair"
        if m.token <> ""
            ' Best effort: tell SPOOLROOM to forget this TV, then forget the token here either way.
            body = {}
            Request("POST", "/api/tv/unpair", body, true, 5000)
            ClearToken()
        end if
        m.top.dashboard = {}
        ClearPictures()
        EnterPairing()
    end if
end sub

' ---------------------------------------------------------------- pairing ---

sub PairingStep()
    if m.pairSession = invalid
        StartPairing()
        return
    end if
    if ClockMs() >= m.pairSession.expiresAt
        StartPairing()
        return
    end if

    body = {}
    body.AddReplace("pollToken", m.pairSession.pollToken)
    res = Request("POST", "/api/tv/pair/poll", body, false, 15000)
    if res.code <> 200 or not IsObjectValue(res.json)
        PairingTrouble(res)
        return
    end if

    m.failures = 0
    status = StrOf(res.json, "status")
    if status = "approved"
        token = StrOf(res.json, "token")
        if token <> ""
            SaveToken(token)
            m.pairSession = invalid
            m.top.pairingStatus = "approved"
            EnterDashboard()
            return
        end if
    else if status = "expired"
        StartPairing()
        return
    end if
    m.top.pairingStatus = "waiting"
    m.nextAt = ClockMs() + m.pairSession.intervalMs
end sub

sub StartPairing()
    m.pairSession = invalid
    m.top.pairing = { code: "", expiresInSec: 0 }

    info = CreateObject("roDeviceInfo")
    body = {}
    body.AddReplace("deviceName", info.GetFriendlyName())
    body.AddReplace("deviceModel", info.GetModelDisplayName() + " (" + info.GetModel() + ")")
    body.AddReplace("deviceId", info.GetChannelClientId())
    res = Request("POST", "/api/tv/pair/start", body, false, 15000)

    code = UCase(StrOf(res.json, "pairCode"))
    pollToken = StrOf(res.json, "pollToken")
    if res.code <> 200 or code = "" or pollToken = ""
        PairingTrouble(res)
        return
    end if

    m.failures = 0
    ttlSec = Int(ClampNum(NumOr(res.json, "expiresInSec", 600), 30, 3600))
    intervalMs = Int(ClampNum(NumOr(res.json, "intervalMs", 5000), 2000, 60000))
    m.pairSession = { pollToken: pollToken, expiresAt: ClockMs() + ttlSec * 1000, intervalMs: intervalMs }
    m.top.pairing = { code: code, expiresInSec: ttlSec }
    m.top.pairingStatus = "waiting"
    m.nextAt = ClockMs() + intervalMs
end sub

sub PairingTrouble(res as object)
    m.failures = m.failures + 1
    delay = BackoffMs()
    if res.code = 429 and delay < 30000 then delay = 30000
    m.top.pairingStatus = "Can't reach SPOOLROOM (" + Describe(res) + "). Trying again in " + NumText(delay \ 1000) + " s."
    m.nextAt = ClockMs() + delay
end sub

' -------------------------------------------------------------- dashboard ---

sub DashboardStep()
    res = Request("GET", "/api/tv/dashboard", invalid, true, 20000)
    if res.code = 200 and IsObjectValue(res.json)
        m.failures = 0
        refreshMs = Int(ClampNum(NumOr(res.json, "refreshMs", 15000), 5000, 600000))
        ' Show the data right away with the pictures already here, then fetch new ones.
        AttachPictures(res.json)
        m.top.dashboard = res.json
        PublishNet(true, "", 0)
        if FetchPictures(res.json)
            AttachPictures(res.json)
            m.top.dashboard = res.json
        end if
        m.nextAt = ClockMs() + refreshMs
    else if res.code = 401
        ' Revoked or unknown token: forget it and pair again.
        ClearToken()
        m.top.dashboard = {}
        ClearPictures()
        EnterPairing()
    else
        m.failures = m.failures + 1
        delay = BackoffMs()
        PublishNet(false, Describe(res), delay)
        m.nextAt = ClockMs() + delay
    end if
end sub

sub PublishNet(ok as boolean, message as string, retryMs as integer)
    m.top.net = { ok: ok, message: message, retryInSec: retryMs \ 1000, failures: m.failures }
end sub

' 5 s, 10 s, 20 s ... capped at 5 min.
function BackoffMs() as integer
    delay = 5000
    for i = 2 to m.failures
        delay = delay * 2
        if delay >= 300000 then return 300000
    end for
    return delay
end function

function Describe(res as object) as string
    serverMessage = StrOf(res.json, "error")
    if res.code <= 0
        if res.failure <> "" then return res.failure
        return "no connection"
    end if
    if res.code = 429 then return "too many requests"
    if res.code >= 200 and res.code < 300 then return "unexpected answer from the server"
    if res.code >= 500 then return "server error " + NumText(res.code)
    if serverMessage <> "" then return serverMessage
    return "HTTP " + NumText(res.code)
end function

' --------------------------------------------------------------- pictures ---

' Adds picture.localUri to every slot whose picture is downloaded.
sub AttachPictures(data as object)
    for each slot in SlotsWithPictures(data)
        key = StrOf(slot.picture, "key")
        if m.pictures.DoesExist(key) then slot.picture.AddReplace("localUri", m.pictures[key])
    end for
end sub

' Downloads up to 8 pictures not cached yet (a failed one waits 10 min). True when any arrived.
' The path is built from the key, never taken from the server, so the token only goes to
' /api/tv/pictures/ on this server.
function FetchPictures(data as object) as boolean
    got = false
    tries = 0
    shown = {}
    for each slot in SlotsWithPictures(data)
        key = StrOf(slot.picture, "key")
        shown[key] = true
        retryAt = 0
        if m.pictureRetryAt.DoesExist(key) then retryAt = m.pictureRetryAt[key]
        if not m.pictures.DoesExist(key) and tries < 8 and ClockMs() >= retryAt
            tries = tries + 1
            file = "tmp:/spoolroom-pic-" + key + ".jpg"
            if Download("/api/tv/pictures/" + key, file, 10000) = 200
                m.pictures[key] = file
                m.pictureRetryAt.Delete(key)
                got = true
            else
                DeleteTmpFile(file)
                m.pictureRetryAt[key] = ClockMs() + 600000
            end if
        end if
    end for
    ' Keep tmp: small: past 48 cached pictures, forget the ones no longer on the dashboard.
    if m.pictures.Count() > 48
        for each key in m.pictures.Keys()
            if not shown.DoesExist(key)
                DeleteTmpFile(m.pictures[key])
                m.pictures.Delete(key)
            end if
        end for
    end if
    return got
end function

sub ClearPictures()
    for each key in m.pictures.Keys()
        DeleteTmpFile(m.pictures[key])
    end for
    m.pictures = {}
    m.pictureRetryAt = {}
end sub

sub DeleteTmpFile(file as string)
    fs = CreateObject("roFileSystem")
    if fs.Exists(file) then fs.Delete(file)
end sub

' GET path into file with the TV token. Returns the HTTP status (0 / negative on failure).
function Download(path as string, file as string, timeoutMs as integer) as integer
    xfer = CreateObject("roUrlTransfer")
    port = CreateObject("roMessagePort")
    xfer.SetMessagePort(port)
    xfer.SetUrl(m.server + path)
    if LCase(Left(m.server, 8)) = "https://" then xfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
    xfer.AddHeader("Accept", "image/jpeg")
    xfer.AddHeader("Authorization", "Bearer " + m.token)
    if not xfer.AsyncGetToFile(file) then return 0
    msg = wait(timeoutMs, port)
    if type(msg) = "roUrlEvent" then return msg.GetResponseCode()
    xfer.AsyncCancel()
    return 0
end function

' ------------------------------------------------------------------- http ---

' One JSON request with a hard timeout. Returns { code, json, failure }.
' code is the HTTP status, a negative transfer error, or 0 when it never completed.
function Request(method as string, path as string, body as dynamic, useToken as boolean, timeoutMs as integer) as object
    result = { code: 0, json: invalid, failure: "" }
    xfer = CreateObject("roUrlTransfer")
    port = CreateObject("roMessagePort")
    xfer.SetMessagePort(port)
    xfer.SetUrl(m.server + path)
    if LCase(Left(m.server, 8)) = "https://"
        ' Roku's built-in CA bundle verifies the server's certificate.
        xfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
    end if
    xfer.RetainBodyOnError(true)
    xfer.EnableEncodings(true)
    xfer.AddHeader("Accept", "application/json")
    if useToken then xfer.AddHeader("Authorization", "Bearer " + m.token)

    started = false
    if method = "POST"
        xfer.AddHeader("Content-Type", "application/json")
        started = xfer.AsyncPostFromString(FormatJson(body))
    else
        started = xfer.AsyncGetToString()
    end if
    if not started
        result.failure = "the request could not start"
        return result
    end if

    msg = wait(timeoutMs, port)
    if type(msg) = "roUrlEvent"
        result.code = msg.GetResponseCode()
        if result.code > 0
            text = msg.GetString()
            if text <> "" then result.json = ParseJson(text, "i")
        else
            result.failure = msg.GetFailureReason()
        end if
    else
        xfer.AsyncCancel()
        result.failure = "timed out"
    end if
    return result
end function

' --------------------------------------------------------- clock, config ---

function ClockMs() as integer
    return m.clock.TotalMilliseconds()
end function

' roTimespan counts milliseconds in a 32-bit Integer; re-mark it daily so it never wraps.
sub RebaseClock()
    elapsed = m.clock.TotalMilliseconds()
    if elapsed < 86400000 then return
    m.clock.Mark()
    m.nextAt = m.nextAt - elapsed
    if m.pairSession <> invalid then m.pairSession.expiresAt = m.pairSession.expiresAt - elapsed
end sub

function ServerUrl() as string
    url = CreateObject("roAppInfo").GetValue("spoolroom_server").Trim()
    if url = "" then url = "https://spoolroom.my.test"
    while Right(url, 1) = "/"
        url = Left(url, Len(url) - 1)
    end while
    return url
end function

function ServerLabel(url as string) as string
    if LCase(Left(url, 8)) = "https://" then return Mid(url, 9)
    if LCase(Left(url, 7)) = "http://" then return Mid(url, 8)
    return url
end function

' --------------------------------------------------------------- registry ---

function LoadToken() as string
    if m.registry.Exists(m.tokenKey) then return m.registry.Read(m.tokenKey)
    return ""
end function

sub SaveToken(token as string)
    m.token = token
    m.registry.Write(m.tokenKey, token)
    m.registry.Flush()
end sub

sub ClearToken()
    m.token = ""
    m.registry.Delete(m.tokenKey)
    m.registry.Flush()
end sub
