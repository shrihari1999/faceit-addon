const faceitApiKey = '2dcfe758-ab25-46e0-b20f-f1fe87345e1b'

function getHeaders(){
    return {
        "accept": "application/json, text/plain, */*",
        "accept-language": "en-US,en;q=0.9",
        "faceit-referer": "web-next",
        "priority": "u=1, i",
        "sec-ch-ua": "\"Chromium\";v=\"130\", \"Google Chrome\";v=\"130\", \"Not?A_Brand\";v=\"99\"",
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": "\"Windows\"",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin"
    }
}

// ---------------------------------------------------------------------------
// FACEIT open API rate limiting
// The open API allows 20 requests per second per IP. Requests go out
// immediately while fewer than OPEN_API_MAX_PER_WINDOW were sent in the last
// second; only the excess waits for the window to slide. A 429 is retried.
// ---------------------------------------------------------------------------
const OPEN_API_MAX_PER_WINDOW = 18
const OPEN_API_WINDOW_MS = 1000
const OPEN_API_MAX_RETRIES = 3
let openApiSentAt = []
let openApiQueue = []
let openApiDrainTimer = null

function openApiFetch(url){
    return new Promise((resolve, reject) => {
        openApiQueue.push({ url, resolve, reject, attempts: 0 })
        drainOpenApiQueue()
    })
}

function drainOpenApiQueue(){
    if(openApiDrainTimer){
        return
    }
    const now = Date.now()
    openApiSentAt = openApiSentAt.filter(t => now - t < OPEN_API_WINDOW_MS)
    while(openApiQueue.length && openApiSentAt.length < OPEN_API_MAX_PER_WINDOW){
        openApiSentAt.push(now)
        sendOpenApiRequest(openApiQueue.shift())
    }
    if(openApiQueue.length){
        const wait = OPEN_API_WINDOW_MS - (now - openApiSentAt[0])
        openApiDrainTimer = setTimeout(() => {
            openApiDrainTimer = null
            drainOpenApiQueue()
        }, Math.max(wait, 0))
    }
}

function sendOpenApiRequest(job){
    fetch(job.url, {
        "headers": {
            "accept": "application/json, text/plain, */*",
            "accept-language": "en-US,en;q=0.9",
            'authorization': `Bearer ${faceitApiKey}`
        },
    })
    .then(r => {
        if(r.status === 429 && job.attempts < OPEN_API_MAX_RETRIES){
            job.attempts++
            setTimeout(() => {
                openApiQueue.unshift(job)
                drainOpenApiQueue()
            }, OPEN_API_WINDOW_MS)
            return
        }
        if(!r.ok){
            throw new Error(`FACEIT open API ${r.status} for ${job.url}`)
        }
        return r.json().then(job.resolve)
    })
    .catch(job.reject)
}

// Returns up to the last 1000 cs2 matches of a player. Pages that fail are
// skipped so one bad response doesn't wipe out the rest.
async function fetchMatchHistory(playerId){
    const statsResponse = await fetch(`https://api.faceit.com/stats/v1/stats/users/${playerId}/games/cs2`)
    if(!statsResponse.ok){
        throw new Error(`FACEIT stats ${statsResponse.status} for ${playerId}`)
    }
    const stats = await statsResponse.json()
    const numberOfMatches = Math.min(Number(stats?.lifetime?.m1) || 0, 1000) // max 1000
    const limit = 100 // max 100
    const pages = []
    for(let offset = 0; offset < numberOfMatches; offset += limit){
        pages.push(openApiFetch(`https://open.faceit.com/data/v4/players/${playerId}/history?game=cs2&offset=${offset}&limit=${limit}`))
    }
    const results = await Promise.allSettled(pages)
    const matches = []
    results.forEach(result => {
        if(result.status === 'fulfilled' && Array.isArray(result.value?.items)){
            matches.push(...result.value.items)
        }
        else if(result.status === 'rejected'){
            console.warn('[FACEIT Add-on]', result.reason)
        }
    })
    return matches
}

const suspiciousKeywords = ["-rep", "wall", "hack", "cheat"];
function isSuspicious(comment) {
    return suspiciousKeywords.some(keyword =>
      comment.toLowerCase().includes(keyword)
    );
}

function updateSuspiciousComments(playerId, text){
    let commentsContainer = document.getElementById(`suspicious-comments-${playerId}`)
    if(commentsContainer){
        commentsContainer.innerHTML = `<span style="color: #a7a7a7; font-size: 12px;">Sus comments: ${text}</span>`
    }
}

function sendMessageAsync(message){
    return new Promise(resolve => {
        chrome.runtime.sendMessage(message, response => {
            if(chrome.runtime.lastError){
                console.warn('[FACEIT Add-on]', chrome.runtime.lastError.message)
                resolve(null)
                return
            }
            resolve(response)
        })
    })
}

async function loadSuspiciousComments(playerId, steamProfile){
    try{
        const firstHtml = await sendMessageAsync({'type': 'comments-first', 'data': {profile: steamProfile}})
        if(typeof firstHtml !== 'string'){
            updateSuspiciousComments(playerId, '?')
            return
        }
        const parser = new DOMParser();
        const htmlDocument = parser.parseFromString(firstHtml, "text/html");
        if(htmlDocument.getElementsByClassName('profile_private_info').length){
            updateSuspiciousComments(playerId, 'Private')
            return
        }
        const script = Array.from(htmlDocument.querySelectorAll("script")).find(s => s.textContent.includes("InitializeCommentThread"));
        if(!script){
            updateSuspiciousComments(playerId, 'Off')
            return
        }
        const totalCountMatch = script.textContent.match(/"total_count"\s*:\s*(\d+)/)
        const pageSizeMatch = script.textContent.match(/"pagesize"\s*:\s*(\d+)/)
        let totalPages = 1
        if(totalCountMatch && pageSizeMatch){
            totalPages = Math.ceil(parseInt(totalCountMatch[1], 10) / parseInt(pageSizeMatch[1], 10))
        }
        let htmlPages = []
        if(totalPages > 1){
            htmlPages = await sendMessageAsync({'type': 'comments', 'data': {profile: steamProfile, totalPages: totalPages}})
            if(!Array.isArray(htmlPages)){
                htmlPages = []
            }
        }
        htmlPages.push(firstHtml)
        let suspiciousCount = 0
        for (const html of htmlPages) {
            const pageDocument = parser.parseFromString(html, "text/html");
            let comments = Array.from(pageDocument.getElementsByClassName('commentthread_comment_text')).map(el => el.textContent.trim())
            suspiciousCount += comments.filter(isSuspicious).length
        }
        updateSuspiciousComments(playerId, suspiciousCount)
    }
    catch(error){
        console.warn('[FACEIT Add-on] suspicious comments failed', error)
        updateSuspiciousComments(playerId, '?')
    }
}

async function loadMaxLevel(playerId){
    let maxLevel = 0
    let text
    try{
        const matches = await fetchMatchHistory(playerId)
        matches.forEach(match => {
            const { faction1, faction2 } = match['teams']
            const allPlayers = [...(faction1?.['players'] || []), ...(faction2?.['players'] || [])]
            allPlayers.forEach(factionPlayer => {
                if(factionPlayer['player_id'] == playerId){
                    maxLevel = Math.max(maxLevel, Number(factionPlayer['skill_level']) || 0)
                }
            })
        })
        text = maxLevel || '?'
    }
    catch(error){
        console.warn('[FACEIT Add-on] max level failed', error)
        text = '?'
    }
    let levelColor = maxLevel == 1 ? '#ffffff' : maxLevel < 4 ? '#32d35a' : maxLevel < 8 ? '#efd02a' : maxLevel < 10 ? '#ff6309' : '#e24d14';
    if(!maxLevel){
        levelColor = '#a7a7a7'
    }
    let eloContainer = document.getElementById(`max-level-${playerId}`)
    if(eloContainer){
        eloContainer.innerHTML = `<span style="font-size: 10px; color: #a7a7a7;">Max</span>&nbsp;<span style="font-size: 10px; color: ${levelColor};">${text}</span>`
    }
}

function setAdsHidden(hidden){
    // FACEIT ads: match on the component name only, FACEIT changes the prefix (style__, Overview__, ...) and hash suffix between deploys
    // VisusGG extension ads: sponsor cards it injects into the match room and profile pages
    document.querySelectorAll('[class*="__AdPlacementWrapper"], [class*="__AdPlaceholderHolder"], .VisusGG-sponsor').forEach(ad => {
        ad.style.display = hidden ? 'none' : ''
    })
}

const SETTING_DEFAULTS = {
    autoAccept: true,
    showHistory: true,
    showMaxLevel: true,
    showSuspiciousComments: true,
    hideAds: true,
}

window.onload = () => {
    chrome.storage.local.get(
        Object.keys(SETTING_DEFAULTS),
        (stored) => {
            const settings = {}
            Object.keys(SETTING_DEFAULTS).forEach(key => {
                settings[key] = stored[key] !== undefined ? stored[key] : SETTING_DEFAULTS[key]
            })

            // apply popup changes without needing a page reload
            chrome.storage.onChanged.addListener((changes, areaName) => {
                if(areaName !== 'local'){
                    return
                }
                Object.keys(SETTING_DEFAULTS).forEach(key => {
                    if(changes[key]){
                        settings[key] = changes[key].newValue !== undefined ? changes[key].newValue : SETTING_DEFAULTS[key]
                    }
                })
                if(changes.hideAds){
                    setAdsHidden(settings.hideAds)
                }
                if(changes.customAudioDataUrl || changes.audioEnabled){
                    // mute or unmute this tab to match the new audio settings
                    chrome.runtime.sendMessage({'type': 'alert', 'data': 'sync-mute'});
                }
            })

            // wait for match
            chrome.runtime.sendMessage({'type': 'alert', 'data': 'mute'});
            let shield = false
            var mutationObserver = new MutationObserver(function (){
                if(settings.hideAds){
                    setAdsHidden(true)
                }
                let matchCame = false
                if(document.querySelector('div[role="dialog"]')){
                    let buttons = document.querySelectorAll('div[role="dialog"] button')
                    let declineButtonFound = false
                    for (let i = 0; i < buttons.length; i++) {
                        const node = buttons[i];
                        if(node.innerText.toLowerCase() == 'decline'){
                            declineButtonFound = true
                        }
                        if(node.innerText.toLowerCase() == 'accept' && !declineButtonFound){
                            matchCame = true
                            if(settings.autoAccept){
                                setTimeout(() => {
                                    node.click()
                                }, 1000);
                            }
                            break
                        }
                    }
                }
                if(matchCame){
                    if(!shield){
                        shield = true
                        chrome.runtime.sendMessage({'type': 'alert', 'data': 'play'});
                    }
                }
                else{
                    if(shield){
                        shield = false
                    }
                }
            })
            mutationObserver.observe(document.body, {attributes: true, subtree: true, childList: true, characterData: true})
            if(settings.hideAds){
                setAdsHidden(true)
            }

            let countShield = false
            let historyShield = false

            let counter = {}
            let counterReady = false
            let nicknameToId = {}
            // nicknames as stored in the match (anyone in this room), and ids of opponents
            let matchNicknames = new Set()
            let opponentIds = new Set()
            // current nickname -> pending/finished lookup, for players renamed after the match
            let nicknameLookups = {}

            async function processMatchRoom(){
                const sessionResponse = await fetch("https://www.faceit.com/api/users/v1/sessions/me", {
                    "headers": getHeaders(),
                    "mode": "cors",
                    "credentials": "include"
                })
                const session = await sessionResponse.json()
                let userId = session['payload']['id']

                // scan all matches of player
                let myMatches = []
                try{
                    myMatches = await fetchMatchHistory(userId)
                }
                catch(error){
                    console.warn('[FACEIT Add-on] own match history failed', error)
                }

                // accumulate counter
                counter = {}
                myMatches.forEach(match => {
                    try{
                        const { faction1, faction2 } = match['teams']
                        let opponentFaction = faction1['players'].find(player => {
                            return player['player_id'] == userId
                        }) === undefined
                        let opponentWon;
                        if(opponentFaction){
                            opponentFaction = faction1
                            opponentWon = match['results']['winner'] == 'faction1'
                        }
                        else{
                            opponentFaction = faction2
                            opponentWon = match['results']['winner'] == 'faction2'
                        }
                        opponentFaction['players'].forEach(player => {
                            let key = player['player_id']
                            let matchEntry = {
                                url: match['faceit_url'].replace('{lang}', 'en'),
                                won: !opponentWon
                            }
                            if(counter[key]){
                                counter[key].matches.push(matchEntry)
                                counter[key].won += Number(!opponentWon)
                                counter[key].lost += Number(opponentWon)
                            }
                            else{
                                counter[key] = {
                                    name: player['nickname'],
                                    matches: [matchEntry],
                                    won: Number(!opponentWon),
                                    lost: Number(opponentWon)
                                }
                            }
                        });
                    }
                    catch(error){
                        console.warn('[FACEIT Add-on] skipped a malformed match', error)
                    }
                });

                // assign counts to each player
                let matchId = location.href.split('room/')[1]
                const matchResponse = await fetch(`https://api.faceit.com/match/v2/match/${matchId}`)
                const matchData = await matchResponse.json()
                const { faction1, faction2 } = matchData['payload']['teams']
                let opponentFactions = []
                let opponentFactionIs1 = faction1['roster'].find(player => {
                        return player['id'] == userId
                }) === undefined
                let opponentFactionIs2 = faction2['roster'].find(player => {
                        return player['id'] == userId
                }) === undefined
                if(opponentFactionIs1){
                    opponentFactions.push({opponentFaction: faction1, rosterContainerName: 'roster1'})
                }
                if(opponentFactionIs2){
                    opponentFactions.push({opponentFaction: faction2, rosterContainerName: 'roster2'})
                }
                faction1['roster'].concat(faction2['roster']).forEach(player => {
                    matchNicknames.add(player['nickname'])
                })
                opponentFactions.forEach(opponentFactionObject => {
                    opponentFactionObject.opponentFaction['roster'].forEach(player => {
                        // one opponent failing must not stop the others
                        try{
                            processOpponent(player, opponentFactionObject.rosterContainerName)
                        }
                        catch(error){
                            console.warn('[FACEIT Add-on] failed to process opponent', player['nickname'], error)
                        }
                    });
                });
                counterReady = true
            }

            function processOpponent(player, rosterContainerName){
                let playerName = player['nickname']
                nicknameToId[playerName] = player['id']
                opponentIds.add(player['id'])
                let playerHistory = counter[player['id']] || { matches: [], won: 0, lost: 0 }
                let rowFound = false
                // update player history
                let rosterContainer = document.querySelector(`div[name="${rosterContainerName}"]`)
                let divs = rosterContainer ? rosterContainer.querySelectorAll('div') : []
                for (let i = 0; i < divs.length; i++) {
                    if((divs[i].innerText == playerName) && (divs[i].previousSibling === null)){
                        rowFound = true
                        if(settings.showHistory){
                            let historyContainer = divs[i].cloneNode()
                            historyContainer.innerHTML = `<span style="color: #32d35a">Your Ws</span>: ${playerHistory.won}&emsp;<span style="color: #ff6c20">Your Ls</span>: ${playerHistory.lost}`
                            divs[i].after(historyContainer)
                        }

                        if(settings.showMaxLevel){
                            try{
                                let node = divs[i]
                                while (node && node !== document) {
                                    if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'DIV' && [...node.classList].some(cls => cls.startsWith('ListContentPlayer__Body'))) {
                                        let eloNumber = node.querySelector('div[class*="TextBlock__Holder"]')
                                        let eloContainer = eloNumber ? eloNumber.cloneNode() : document.createElement('div')
                                        eloContainer.setAttribute('id', `max-level-${player['id']}`)
                                        eloContainer.style.flexDirection = 'row'
                                        eloContainer.style.justifyContent = 'space-evenly'
                                        if(eloNumber){
                                            eloNumber.appendChild(eloContainer)
                                        }
                                        else{
                                            let levelSvg = node.querySelector('div[class*="__EndSlotContainer"] svg')
                                            if(levelSvg){
                                                levelSvg.before(eloContainer)
                                            }
                                        }

                                        let middleContainer = node.querySelector('div[class*="ListContentPlayer__MiddleSlotWrapper"]')
                                        if(middleContainer){
                                            middleContainer.style.flexDirection = 'column'
                                        }
                                        break
                                    }
                                    node = node.parentNode;
                                }
                            }
                            catch(error){
                                console.warn('[FACEIT Add-on] could not place max level for', playerName, error)
                            }
                        }

                        if(settings.showSuspiciousComments){
                            let commentsContainer = divs[i].cloneNode()
                            commentsContainer.setAttribute('id', `suspicious-comments-${player['id']}`)
                            divs[i].after(commentsContainer)
                        }

                        break
                    }
                }

                if(!rowFound){
                    return
                }
                if(settings.showMaxLevel){
                    // get and update max level
                    loadMaxLevel(player['id'])
                }
                if(settings.showSuspiciousComments){
                    loadSuspiciousComments(player['id'], player['gameId'])
                }
            }

            // the player card shows the player's current nickname, but the match data has the nickname
            // at match time. If the opponent renamed since, resolve the current nickname to an id once.
            function resolveRenamedOpponent(playerName){
                if(playerName in nicknameLookups || matchNicknames.has(playerName)){
                    return
                }
                nicknameLookups[playerName] = openApiFetch(`https://open.faceit.com/data/v4/players?nickname=${encodeURIComponent(playerName)}`)
                .then(profile => {
                    if(profile && opponentIds.has(profile['player_id'])){
                        nicknameToId[playerName] = profile['player_id']
                        showPlayerCardHistory()
                    }
                })
                .catch(error => {
                    console.warn('[FACEIT Add-on] could not resolve nickname', playerName, error)
                })
            }

            // show history in player modal
            function showPlayerCardHistory(){
                if(!settings.showHistory || !counterReady){
                    return
                }
                let playerNameContainer = document.querySelector('div[class*="__NameContainer"] h5')
                let statsContainer = document.querySelector('div[class*="RatingsAndStats__Container"]')
                let historyContainerExists = Boolean(document.getElementById('history-container'))
                if(!playerNameContainer || !statsContainer || historyContainerExists || historyShield){
                    return
                }
                historyShield = true
                try{
                    let playerName = playerNameContainer.textContent
                    let playerId = nicknameToId[playerName];
                    if(playerId === undefined){
                        resolveRenamedOpponent(playerName)
                    }
                    else if(counter[playerId]){
                        let historyContainer = statsContainer.cloneNode(true)
                        historyContainer.setAttribute('id', 'history-container')
                        let historyHtml = ''
                        counter[playerId].matches.forEach(match => {
                            let span = `<span style="color: ${match.won ? '#32d35a' : '#a7a7a7'}; font-weight: bold; line-height: 20px;">${match.won ? 'W' : 'L'}</span>`
                            let link = `<a href="${match['url']}" target="_blank" style="margin: 0 4px 0 0;">${span}</a>`
                            historyHtml += link
                        });
                        historyContainer.children[0].children[1].textContent = counter[playerId].won + counter[playerId].lost
                        historyContainer.children[1].children[1].textContent = String(Math.round(counter[playerId].won * 100 / (counter[playerId].won + counter[playerId].lost))) + '%'
                        let historyListContainer = historyContainer.children[2]
                        historyListContainer.children[0].textContent = 'Matchrooms'
                        historyListContainer.children[1].style.display = 'flex'
                        historyListContainer.children[1].style.flexWrap = 'wrap'
                        historyListContainer.children[1].innerHTML = historyHtml
                        statsContainer.after(historyContainer)
                        statsContainer.after(`Your history against them`)
                    }
                }
                catch(error){
                    console.warn('[FACEIT Add-on] could not show history in player card', error)
                }
                historyShield = false
            }

            var mutationObserverForReport = new MutationObserver(function (){
                if(Boolean(document.querySelector('div[name="roster1"]'))){
                    // show how many times we have played with each opponent
                    if(!countShield){
                        countShield = true
                        setTimeout(() => {
                            processMatchRoom().catch(error => {
                                console.warn('[FACEIT Add-on] match room processing failed', error)
                            })
                        }, 1000);
                    }
                    showPlayerCardHistory()
                }
                else{
                    if(countShield){
                        countShield = false
                    }
                }
            })
            mutationObserverForReport.observe(document.body, {attributes: true, subtree: true, childList: true, characterData: true})
        }
    )
}
