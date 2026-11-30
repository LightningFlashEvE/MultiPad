const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { test } = require('node:test')
const { compileFunction } = require('node:vm')
const ts = require('typescript')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js')

// Exercise the real SDK, tool registration and model adapter. Replace the keyboard,
// credential store, timer and model endpoint without opening COM or making network requests.
function loadModule(relative, dependencies = {}, globals = {}) {
  const file = resolve(__dirname, relative)
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText
  const exports = {}
  const load = name => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name)
  compileFunction(code, ['require', 'exports', ...Object.keys(globals)], { filename: file })(load, exports, ...Object.values(globals))
  return exports
}

const session = 'cccccccc-0000-0000-0000-000000000000'
const pathToCatalog = '../../src/utils/petCatalog'
const catalog = loadModule('../src/utils/petCatalog.ts')
const guide = loadModule('../electron/controller/petCareGuide.ts', { [pathToCatalog]: catalog })
function payload(generation = 4, fields = {}, foodIds = [], headPet = [0, 0]) {
  const endOfFoods = 33 + foodIds.length * 6
  const p = Buffer.alloc(endOfFoods + 10 + (generation >= 11 ? 5 : generation >= 8 ? 3 : Number(generation === 7))
    + (generation >= 13 ? 17 : 0) + (generation >= 14 ? 2 : 0) + (generation >= 15 ? 2 : 0))
  p.set([1,0,78,0,0,0,0,0,0,12,1,0,65,24,68,45,1,0,0])
  p[31] = 100
  p[32] = foodIds.length
  foodIds.forEach((id, i) => p.set([id,41+i*34,0,129,0,1],33+i*6))
  p.set([246,0,142,139,...headPet], endOfFoods)
  if (generation >= 13) p.set([98,0,116,222,0,0,100,0,8,8,8,8,8,8,8,8,15], p.length - 18)
  if (generation >= 14) p.writeUInt16LE(174, p.length - 24)
  if (generation >= 15) p.set([100,100], p.length - 26)
  if (generation >= 7) p[p.length - 1] = generation
  for (const [i,v] of Object.entries(fields)) p[Number(i)] = v
  return p.subarray(0, [0, 12, 19, endOfFoods, endOfFoods + 4, endOfFoods + 6, endOfFoods + 10, endOfFoods + 11][generation] ?? p.length)
}
function eventPage(events, after = 0) {
  const p = Buffer.alloc(1 + events.length * 12)
  for (const [i, [kind,value,source,detail]] of events.entries()) {
    const offset = 1 + 12*i
    p.writeUInt32LE(after+i+1, offset)
    p.writeUInt32LE((i+1)*40, offset+4)
    p.set([kind,value,source,detail],offset+8)
  }
  return p
}

test('serial protocol probes with reads, and transmits each supported owner gesture exactly once', async () => {
  const { default: ScreenReadback } = loadModule('../electron/controller/screenReadback.ts', {
    [pathToCatalog]: catalog, '../../src/utils/deviceScreenFormat': { DEVICE_SCREEN_SIZES: [] }
  })
  for (const generation of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
    const writes = []
    const reader = new ScreenReadback(async request => {
      const requested = request.readUInt32LE(6), offset = request.readUInt32LE(11)
      writes.push({ requested, offset })
      const effective = requested >= 2 && requested <= generation ? requested : 1
      const data = payload(effective)
      const frame = Buffer.alloc(21 + data.length)
      frame.set([0x4d,0x50,0x53,1])
      request.copy(frame, 4, 4, 6)
      frame[7] = request[10]
      frame.writeUInt32LE(offset, 12)
      frame.writeUInt16LE(data.length, 16)
      frame.set(data, 19)
      let crc = 0xffff
      for (const byte of frame.subarray(0, -2)) {
        crc ^= byte << 8
        for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 65535
      }
      frame.writeUInt16LE(crc, frame.length - 2)
      setImmediate(() => reader.accept(frame))
      return true
    })
    try {
      for (const input of [0,1,2,3,4]) {
        const reply = await reader.readPet({ command: 22, value: input })
        assert.equal(reply.state, generation >= 5 ? 'ready' : 'unsupported')
      }
      assert.deepEqual(writes.filter(p=>!p.offset).map(p=>p.requested), [16,15,14,13,12,11,10,9,8,7,6,5,4,3,2].filter(g=>g>=generation))
      const mutations = writes.filter(p=>p.offset).map(p=>p.offset)
      assert.deepEqual(mutations, generation >= 5 ? [0,1,2,3,4].map(v=>22|(v<<8)) : [])
      for (const value of [16, 17])
        assert.equal((await reader.readPet({command:3,value})).state, generation >= 9 ? 'ready' : 'unsupported')
      for (const cmd of [23, 24, 25, 26])
        assert.equal((await reader.readPet({command:cmd, value:75})).state, generation >= 10 ? 'ready' : 'unsupported')
      if (generation >= 10) assert.equal((await reader.readPet({command:23,value:101})).state, 'unavailable')
      const timing = 2 | (180 << 5) | (68 << 14)
      assert.equal((await reader.readPet({command:27, value:timing})).state, generation >= 11 ? 'ready' : 'unsupported')
      if (generation >= 11) assert.equal(writes.at(-1).offset, 27 | (timing << 8))
      assert.equal((await reader.readPet({ command: 28, value: 1 })).state, generation >= 12 ? 'ready' : 'unsupported')
      if (generation >= 12) {
        assert.equal(writes.at(-1).offset, 28 | (1 << 8))
        assert.equal((await reader.readPet({ command: 28, value: 2 })).state, 'unavailable')
      }
      const table = 125 | (119 << 9)
      assert.equal((await reader.readPet({command:29,value:table})).state, generation >= 13 ? 'ready' : 'unsupported')
      if (generation >= 13) {
        assert.equal(writes.at(-1).offset, 29 | (table << 8))
        assert.equal((await reader.readPet({command:31,value:1})).state, 'ready')
        assert.equal((await reader.readPet({command:31,value:9})).state, 'unavailable')
        assert.equal(catalog.readPetWarehouse(payload(13), 13).warehouse.coins, 100)
        assert.equal((await reader.readPet({command:32,value:0})).state, 'ready')
        assert.equal(writes.at(-1).offset, 32)
        assert.equal((await reader.readPet({command:32,value:1})).state, 'unavailable')
      }
      for (const [command, value] of [[7, 4], [11, 4], [8, 11]])
        assert.equal((await reader.readPet({command, value})).state, generation >= 14 ? 'ready' : 'unsupported')
      assert.equal((await reader.readPet({command:33, value:4})).state, generation >= 16 ? 'ready' : 'unsupported')
      if (generation === 5) assert.equal((await reader.readPet({command:22,value:5})).state, 'unsupported')
    } finally {
      reader.close()
    }
  }
  for (const invalid of [[121,0],[1,3],[0,2]]) assert.equal(catalog.petStateGeneration(payload(5,{},[1],invalid)),0)
  assert.equal(catalog.petLampState(4, 12).lit, false)
  assert.equal(catalog.petLampState(4, 23).lit, true)
  assert.equal(catalog.petLampState(4 | 8 | 16, 12).lit, true)
  assert.equal(catalog.petLampState(4 | 8, 23).lit, false)
  const ball = payload(14, {17:4,18:2,19:11,29:4})
  assert.equal(catalog.petStateGeneration(ball), 14)
  assert.equal(catalog.readStressBallX(ball, 14), 174)
  ball.writeUInt16LE(0xffff, ball.length - 24)
  assert.equal(catalog.petStateGeneration(ball), 0)
  assert.equal(catalog.petStateGeneration(payload(14, {30:6})), 0)
  const multiple = payload(15, {29:4,30:6})
  assert.equal(catalog.petStateGeneration(multiple), 15)
  assert.equal(catalog.readStressBallX(multiple, 15), 174)
  multiple[multiple.length - 26] = 101
  assert.equal(catalog.petStateGeneration(multiple), 0)
})

function fixture(t) {
  const board = { payload: payload(), requests: [], events: [], status: 0 }
  const serial = { pet: async (request, expectedSession) => {
    board.requests.push(request)
    if (expectedSession && expectedSession !== (board.session ?? session)) return {state:'disconnected'}
    if (request.command) {
      board.onWrite?.(request)
      if (board.lostReply) return {state:'unavailable'}
    }
    const bytes = 'after' in request ? eventPage(board.events.slice(request.after,request.after+16),request.after) : board.payload
    if ('after' in request && board.events.length > request.after + 16) bytes[0] |= 2
    return { state: 'ready', session: board.session ?? session, status: board.status, payload: bytes }
  } }
  const mcp = loadModule('../electron/controller/petMcp.ts', {
    './serialPort': serial, [pathToCatalog]: catalog, './petCareGuide': guide
  })
  const server = mcp.createPetMcp(), client = new Client({name:'test',version:'1'})
  const [c,s] = InMemoryTransport.createLinkedPair()
  t.after(() => Promise.all([client.close(), server.close()]))
  return { board, mcp, client, async start() { await server.connect(s); await client.connect(c) },
    async call(name,args={}) { const r = await client.callTool({name,arguments:args});assert(!r.isError,JSON.stringify(r.content));return r.structuredContent } }
}

test('an MCP client discovers the offline care guide and generation-specific actions', async t => {
  const f = fixture(t)
  await f.start()
  assert.match(f.client.getInstructions(), /pet_get_care_guide/)
  assert.match(f.client.getInstructions(), /pet_get_events/)
  const tool = (await f.client.listTools()).tools.find(x => x.name === 'pet_get_care_guide')
  assert(tool.annotations.readOnlyHint)
  const rules = await f.call(tool.name)
  assert.match(rules.actions.eat, /饱食度/)
  assert.equal(Object.keys(rules.food.fruits).length, 8)
  assert.deepEqual(f.board.requests, [])
  for (const generation of [1,2,3,4,5]) {
    f.board.payload = payload(generation)
    const state = await f.call('pet_get_state'), a = state.availableNow
    assert.equal(state.generation, generation)
    assert.deepEqual(state.headPet, generation === 6 ? { remainingMs: 0, gesture: null, phase: 0 } : generation >= 5 ? { remainingMs: 0, gesture: null } : null)
    assert.equal(a.actions.includes('gaze_owner'), generation >= 2)
    assert(!a.actions.includes('fetch'));assert(!a.actions.includes('fall'))
    assert.equal(a.placeToys.includes('carrot_toy'), generation >= 3)
    assert.equal(a.useToys.includes('rabbit_hutch'), generation === 2 || generation === 3)
    assert.equal(a.visitDecorations.includes('rabbit_hutch'), generation >= 4)
  }
  f.board.payload = payload(2, {17:1,18:2})
  const old = (await f.call('pet_get_state')).availableNow
  assert.equal(old.feed,false);assert.deepEqual(old.actions,[]);assert.deepEqual(old.scenes,['nursery'])
})

test('the nursery lamp reports installation and switches at dusk and dawn', async t => {
  const f = fixture(t)
  await f.start()
  f.board.payload = payload(11)
  assert.equal((await f.call('pet_get_state')).pendantLamp, null)
  f.board.payload = payload(12, { 27: 4 })
  for (const [hour, lit] of [[5, true], [6, false], [18, false], [19, true]]) {
    f.board.payload[9] = hour
    assert.deepEqual((await f.call('pet_get_state')).pendantLamp, { installed: true, lit })
  }
  const nursery = await f.call('pet_list_decorations', { scene: 'nursery' })
  assert(nursery.decorations.some(item => item.id === 'pendant_lamp' && item.installed && item.lit && !item.movable))
  await f.call('pet_set_pendant_lamp', { installed: false })
  assert.equal(f.board.requests.at(-1).command, 28)
  assert.equal(f.board.requests.at(-1).value, 0)
})

test('the MCP state reports every placed toy and its own readiness', async t => {
  const f = fixture(t)
  await f.start()
  f.board.payload = payload(15, {29:4,30:6})
  f.board.payload[f.board.payload.length - 26] = 45
  const falling = await f.call('pet_get_state')
  assert.deepEqual(falling.placedToys, {garden:['stress_ball'], nursery:['carrot_toy','stress_ball']})
  assert.deepEqual(falling.toyDropById, {carrot_toy:100, stress_ball:45})
  assert.deepEqual(falling.availableNow.interactToys, ['carrot_toy'])
  f.board.payload[f.board.payload.length - 26] = 100
  assert.deepEqual((await f.call('pet_get_state')).availableNow.interactToys, ['carrot_toy','stress_ball'])
})

test('live availability follows floor capacity, satiety, rest, toy drop and work mode', async t => {
  const f=fixture(t);await f.start()
  const available=async(fields,ids=[])=>{
    f.board.payload=payload(4,fields,ids)
    return (await f.call('pet_get_state')).availableNow
  }
  let a=await available({12:100,27:1,30:2},[1])
  assert(a.feed);assert.equal(a.foodSlots,7);assert(!a.actions.includes('eat'))
  assert(!a.setHour);assert.deepEqual(a.interactToys,['carrot_toy'])
  a=await available({30:2,31:25})
  assert.deepEqual(a.interactToys,[]);assert.deepEqual(a.placeToys,['carrot_toy'])
  a=await available({8:1},[1,2,3,4,5,6,7,8])
  assert(!a.feed);assert.deepEqual(a.actions,[]);assert.deepEqual(a.visitDecorations,[])
  a=await available({17:1,18:2,1:2})
  assert.deepEqual(a.actions,['sleep']);assert.deepEqual(a.interactToys,[])
  a=await available({17:1,18:2,1:2,27:2})
  assert(a.actions.includes('idle'));assert.match(a.careNote,/长睡/)
  a=await available({0:0})
  assert(!a.feed);assert.deepEqual(a.actions,[]);assert.deepEqual(a.moveDecorations,[]);assert(!a.setHour)
  assert(a.setMode)
  f.board.status=5
  const failed=await f.client.callTool({name:'pet_feed',arguments:{fruit:'apple'}})
  assert(failed.isError);assert.equal(failed.structuredContent.error.code,'inactive')
  f.board.status = catalog.petOutOfStockStatus
  const empty = await f.client.callTool({name:'pet_feed', arguments:{fruit:'apple'}})
  assert(empty.isError)
  assert.deepEqual(empty.structuredContent.error, {
    code:'out_of_stock', message:'苹果库存已用完，可在商店补货。'
  })
})

test('sixth-generation state reports both rooms without switching rooms', async t => {
  const f = fixture(t)
  await f.start()
  const current = payload(6, { 16: 1 }, [1])
  const tail = 39
  current[tail + 7] = 3
  current[tail + 8] = 72
  current[tail + 9] = 1
  f.board.payload = Buffer.concat([current, Buffer.from([2, 180, 0, 129, 0, 1])])
  const {structuredContent: state} = await f.client.callTool({name:'pet_get_state', arguments:{}})
  assert.equal(state.facing, 'right')
  assert.equal(state.foods[0].fruit, 'apple')
  assert.deepEqual(state.otherRoom, {scene:'garden', toyDropProgress:72,
    foods:[{fruit:'banana', x:180, y:129, stage:'landed'}]})
  assert.deepEqual(state.awaitingPlay, {garden:true,nursery:false})
  assert.equal(catalog.petStateGeneration(f.board.payload.subarray(0,-1)), 0)
})

test('idle plans allow variable length, isolate invalid actions and wait briefly for the rabbit', async t => {
  const f = fixture(t)
  const saved = new Map()
  class Store { get(key) { return saved.get(key) } set(key, value) { saved.set(key, value) } }
  let timer, scheduledDelay, modelRequest, reply, beforeResponse, calls = 0, now = 10_000, whenWaiting
  let providerFailure, retryAfter
  const ai = loadModule('../electron/controller/petAi.ts', {
    electron: {safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}},
    'electron-store': Store, './petMcp': f.mcp, [pathToCatalog]: catalog,
    'node:timers/promises': { setTimeout: async ms => { now += ms; whenWaiting?.() } },
    '../../src/utils/petPersonality': loadModule('../src/utils/petPersonality.ts')
  }, {
    Date: class extends Date { static now() { return now } },
    setTimeout(fn, ms) { scheduledDelay = ms; timer = fn; return 1 },
    clearTimeout() { timer = undefined },
    async fetch(_url, options) {
      calls++
      modelRequest = JSON.parse(options.body)
      beforeResponse?.()
      if (providerFailure === 'offline') throw new TypeError('fixture offline')
      if (providerFailure === 429) return new Response('', {status:429, headers:retryAfter ? {'Retry-After':retryAfter} : {}})
      return new Response(JSON.stringify({ choices: [{ message: reply ?? {} }] }))
    }
  })
  t.after(() => ai.stopPetAi())
  const cfg = {apiUrl:'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',model:'qwen3.8-flash',
    apiKey:'secret-mcp-regression-key',personality:'胆小，喜欢在窝边观察主人。',enabled:false}
  const activity = []
  ai.startPetAi(value => activity.push(value))
  ai.savePetAi(cfg)
  const offer = (...steps) => { reply = {tool_calls:[{type:'function',function:{name:'pet_perform_sequence',arguments:JSON.stringify({steps})}}]} }
  const plan = (...actions) => offer(...(actions.length ? actions : ['rest']).map(behavior => ({behavior})))
  const actions = () => modelRequest.tools[0].function.parameters.properties.steps.items.properties.behavior.enum
  const writes = () => f.board.requests.filter(r => r.command > 0).map(r => r.value)
  const step = async () => {
    now += scheduledDelay; timer()
    while (ai.getPetAi().running) await new Promise(resolve => setImmediate(resolve))
    return ai.getPetAi().status
  }

  const auto = async () => { ai.savePetAi({...cfg, enabled:true}); return step() }
  reply = {tool_calls:[{type:'function',function:{name:'pet_feed',arguments:'{}'}}]}
  assert.equal((await ai.testPetAi('connection')).status.phase, 'error')
  offer({behavior:'blink'})
  assert.equal((await ai.testPetAi('connection')).status.phase, 'idle')
  assert.deepEqual(f.board.requests, [])

  f.board.payload = payload(5, {12:100}, [1], [98,2])
  plan()
  assert.equal((await auto()).phase, 'idle')
  assert(actions().includes('rest') && actions().includes('blink'))

  f.board.payload = payload(6, {12:67, 13:80, 14:55})
  await auto()
  assert.deepEqual(actions(), ['sleep','rest'])
  const modelInput = JSON.parse(modelRequest.messages[1].content)
  assert.equal(modelInput.personality, cfg.personality)
  assert.equal(modelInput.observation.stats.energy, 20)
  assert.equal(modelRequest.enable_thinking, false)
  assert.equal(modelRequest.tools[0].function.parameters.properties.steps.maxItems, 8)
  for (const token of [cfg.apiKey, session, 'recentActivity', 'hutchPosition'])
    assert(!JSON.stringify(modelRequest.messages).includes(token))
  assert(!f.board.requests.some(r => 'after' in r))

  f.board.payload = payload(9, {12:95, 13:0, 14:40, 15:100})
  plan('blink', 'eat', 'walk', 'rest', 'rest', 'jump')
  const requestCount = f.board.requests.length
  assert.equal((await auto()).phase, 'action')
  const roundStart = now
  const modelCalls = calls
  assert.deepEqual(f.board.requests.slice(requestCount).map(r => r.command), [0,0,3])
  assert(!actions().some(action => ['sleep','eat','flee','gaze_owner','trip_angry','binky'].includes(action)))
  assert(activity.some(a => a.step?.label === '眨眼' && a.session === session))
  assert.equal(ai.getPetAiActivity().nextDecisionAt, roundStart + 60_000)
  assert.deepEqual(ai.getPetAiActivity().queue, { next: '散步', remaining: 2 })
  assert.equal(scheduledDelay, 20_000) // Invalid eat is skipped, not rejected as a whole plan.
  f.board.payload = payload(6, {1:8})
  whenWaiting = () => { f.board.payload = payload(6) }
  assert.equal((await step()).phase, 'action')
  whenWaiting = undefined
  assert.equal(now, roundStart + 20_400)
  assert.equal(scheduledDelay, 29_600)
  assert.deepEqual(ai.getPetAiActivity().queue, { next: '跳跃', remaining: 1 })
  f.board.payload = payload(6, {13:90})
  assert.match((await step()).message, /状态已变化.*跳跃/)
  assert.equal(now, roundStart + 50_000)
  assert.equal(scheduledDelay, 10_000)
  assert.equal(calls, modelCalls)
  assert.equal(writes().length, 2)
  plan()
  await step()
  assert.equal(now, roundStart + 60_000)
  assert.equal(calls, modelCalls + 1)

  f.board.payload = payload(6)
  plan('rest','rest','rest','rest','rest','rest','rest','rest')
  await auto()
  assert.equal(scheduledDelay, 80_000)
  plan('jump')
  beforeResponse = () => { f.board.payload = payload(6, {13:90}) }
  assert.match((await auto()).message, /状态已变化.*跳跃/)
  assert.equal(writes().length, 2)
  beforeResponse = undefined

  f.board.payload = payload(6)
  offer({behavior:'blink'})
  assert.equal((await ai.testPetAi('blink')).status.phase, 'action')
  assert.deepEqual(actions(), ['blink'])
  assert.equal(writes().length, 3)
  assert.equal(writes().at(-1), 10)
  f.board.payload = payload(11)
  offer({behavior:'daydream',durationSeconds:'25',untilEnergy:'unused',waitMs:1500},{behavior:'blink'})
  assert.equal((await auto()).phase, 'action')
  assert.equal(writes().at(-1), 8 | (25 << 5))
  assert.equal(scheduledDelay, 25_000)

  const beforeFallback = writes().length
  reply = {}
  const fallback = await auto()
  assert.match(fallback.message, /模型未给出可执行的动作.*本地活动/)
  assert(actions().some(action => catalog.petActionLabels[action] === fallback.lastDecision))
  assert.notEqual(fallback.lastDecision, catalog.petActionLabels.daydream)
  assert.equal(writes().length, beforeFallback + 1)
  f.board.payload = payload(11, {13:80})
  offer({behavior:'run'},{behavior:'eat'})
  assert.match((await auto()).message, /本地活动.*睡觉/)
  assert.equal(writes().at(-1), 2 | (catalog.petMaxDurationSeconds << 5) | (catalog.petRecoveredEnergy << 14))

  await t.test('a rejected long action releases its slot while the next step waits for food', async () => {
    f.board.payload = payload(13)
    offer({behavior:'daydream',durationSeconds:300}, {behavior:'blink'})
    const initialWrites = writes().length
    beforeResponse = () => { f.board.payload = payload(13, {1:3}, [1]) }
    assert.match((await auto()).message, /已跳过/)
    beforeResponse = undefined
    const planCalls = calls
    assert.equal(scheduledDelay, 0)
    for (let i = 0; i < 3; i++) {
      assert.match((await step()).message, /等待进食结束/)
      assert.equal(scheduledDelay, 2000)
      assert.equal(ai.getPetAiActivity().queue.next, '眨眼')
    }
    assert.equal(writes().length, initialWrites)
    f.board.payload = payload(13)
    assert.equal((await step()).lastDecision, '眨眼')
    assert.equal(writes().length, initialWrites + 1)
    assert.equal(calls, planCalls)

    // A skipped slot must not consume an explicit rest or replay an expired step after resume.
    offer({behavior:'daydream',durationSeconds:300}, {behavior:'rest'}, {behavior:'blink'})
    beforeResponse = () => { f.board.payload = payload(13, {1:3}, [1]) }
    assert.match((await auto()).message, /已跳过/)
    assert.equal(scheduledDelay, 10_000)
    beforeResponse = undefined
    f.board.payload = payload(13)
    offer({behavior:'rest'}, {behavior:'daydream',durationSeconds:300}, {behavior:'blink'})
    await auto()
    now += 20_000
    const beforeResume = writes().length
    await step()
    assert.equal(writes().length, beforeResume)
    assert.equal(scheduledDelay, 0)
    assert.equal((await step()).lastDecision, '眨眼')
  })

  await t.test('rate limiting honors seconds and HTTP dates, recovers and leaves local actions available', async () => {
    for (const format of ['seconds','date','missing']) {
      const initialCalls = calls
      const seconds = format === 'missing' ? 60 : 180
      providerFailure = 429
      beforeResponse = () => {
        retryAfter = format === 'seconds' ? '180' : format === 'date' ? new Date(now + 180_000).toUTCString() : undefined
      }
      assert.match((await auto()).source, /模型限流.*本地活动/)
      beforeResponse = undefined
      providerFailure = undefined
      const blocked = await ai.testPetAi('connection')
      assert.match(blocked.status.message, /模型限流/)
      assert.equal(calls, initialCalls + 1)
      for (let elapsed = 60; elapsed < seconds; elapsed += 60) {
        assert.match((await step()).source, /模型限流/)
        assert.equal(calls, initialCalls + 1)
      }
      plan('rest')
      assert.equal((await step()).phase, 'idle')
      assert.equal(calls, initialCalls + 2)
    }
  })

  await t.test('a lost action reply is read back once and never replayed across sessions', async () => {
    for (const scenario of ['observed', 'unconfirmed', 'reconnected']) {
      f.board.payload = payload(13)
      f.board.lostReply = true
      f.board.onWrite = () => {
        if (scenario !== 'unconfirmed') f.board.payload = payload(13,{1:10})
        if (scenario === 'reconnected') f.board.session = 'replacement-keyboard'
      }
      const start = f.board.requests.length
      plan('blink','walk')
      const status = await auto()
      assert.deepEqual(f.board.requests.slice(start).map(r => r.command), [0,0,3,0])
      if (scenario === 'observed') {
        assert.match(status.message, /已回读键盘.*眨眼/)
        assert.equal(ai.getPetAiActivity().queue?.next, '散步')
      } else {
        assert.match(status.message, /键盘未确认.*眨眼/)
        assert.equal(ai.getPetAiActivity().queue, undefined)
      }
      f.board.session = undefined
      f.board.onWrite = undefined
      f.board.lostReply = false
    }
  })

  await t.test('offline variety follows room, energy, mood and device capabilities', async () => {
    providerFailure = 'offline'
    const vigorous = ['jump','run','binky']
    for (const [room, generation] of [[0,13],[1,13],[0,6]]) {
      f.board.payload = payload(generation, {12:85,13:15,14:85,16:room})
      const chosen = []
      for (let i = 0; i < 24; i++) {
        const status = await step()
        const action = catalog.petActions[writes().at(-1) & 31]
        assert.equal(status.lastDecision, catalog.petActionLabels[action])
        assert(actions().includes(action))
        assert(!chosen.slice(-1).includes(action))
        if (vigorous.includes(action)) assert(!chosen.slice(-2).some(previous => vigorous.includes(previous)))
        chosen.push(action)
      }
      if (generation === 13) {
        for (const action of ['daydream','blink','walk','groom_fur','groom_ear','gaze_owner','stand_watch',...vigorous]) assert(chosen.includes(action), action)
        assert.equal(chosen.includes('inspect_table'), room === 1)
      } else {
        for (const action of ['groom_ear','binky','stand_watch','inspect_table']) assert(!chosen.includes(action), action)
      }
    }
    for (const fields of [{12:20},{13:50},{14:30}]) {
      f.board.payload = payload(13,fields)
      for (let i = 0; i < 12; i++) {
        await step()
        assert(!vigorous.includes(catalog.petActions[writes().at(-1) & 31]))
      }
    }
    const recent = JSON.parse(modelRequest.messages[1].content).observation.recentActions
    assert.equal(recent.length, 6)
    assert(recent.every(action => catalog.playableActions.includes(action)))
    providerFailure = undefined
  })

  await t.test('the model can pick either landed toy, using the self-play command', async () => {
    for (const [behavior, value, label] of [['play_stress_ball',4,'玩解压球'], ['play_carrot',2,'玩胡萝卜']]) {
      f.board.payload = payload(16, {30:6, 14:100})
      plan(behavior)
      assert.equal((await auto()).lastDecision, label)
      assert(actions().includes('play_carrot') && actions().includes('play_stress_ball'))
      assert(!actions().includes('place_carrot') && !actions().includes('place_stress_ball'))
      assert.deepEqual(f.board.requests.at(-1), {command:33, value})
    }
  })

  ai.observePetAiSession(null)
  assert.equal(timer, undefined)
  ai.observePetAiSession(session)
  assert.equal(scheduledDelay, 200)
  timer()
  ai.observePetAiSession(null)
  while (ai.getPetAi().running) await new Promise(resolve => setImmediate(resolve))
  assert.equal(timer, undefined)
  assert.equal(ai.getPetAiActivity().message, '等待键盘进入养宠模式')
})

test('MCP passes action duration and optional sleep energy to supported firmware', async t => {
  const f = fixture(t)
  await f.start()
  f.board.payload = payload(11, {13:71})
  const reply = await f.client.callTool({name:'pet_perform_sequence',arguments:{
    steps:[{behavior:'sleep',durationSeconds:180,untilEnergy:68}]
  }})
  assert.deepEqual(reply.structuredContent?.accepted, ['sleep'])
  assert(f.board.requests.some(r=>r.command===27 && r.value===(2 | (180 << 5) | (68 << 14))))
  assert.equal(reply.structuredContent.state.timedRemainingSeconds,0)
  const invalid = await f.client.callTool({name:'pet_play_action',arguments:{action:'groom_fur',durationSeconds:8,untilEnergy:70}})
  assert(invalid.isError)
})

test('rabbit MCP permits sequences but rejects placement, feeding and scene changes before any write', async t => {
  const f=fixture(t)
  const server=f.mcp.createPetMcp(undefined,undefined,'rabbit')
  const client=new Client({name:'rabbit-permissions',version:'1'})
  const [c,s]=InMemoryTransport.createLinkedPair()
  t.after(()=>Promise.all([client.close(),server.close()]))
  await server.connect(s);await client.connect(c)
  assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name).sort(),['pet_get_events','pet_get_state','pet_perform_sequence'])
  for (const behavior of ['apple','place_carrot','place_stress_ball','garden']) {
    const r=await client.callTool({name:'pet_perform_sequence',arguments:{steps:[{behavior:'blink'},{behavior}]}})
    assert(r.isError)
  }
  assert.deepEqual(f.board.requests,[])
})

test('rabbit MCP rechecks toy readiness and placement before starting autonomous play', async t => {
  const f = fixture(t)
  const server = f.mcp.createPetMcp(undefined, undefined, 'rabbit')
  const client = new Client({name:'rabbit-toy-readiness',version:'1'})
  const [c,s] = InMemoryTransport.createLinkedPair()
  t.after(() => Promise.all([client.close(),server.close()]))
  await server.connect(s); await client.connect(c)
  const play = behavior => client.callTool({name:'pet_perform_sequence',arguments:{steps:[{behavior}]}})
  const state = async () => (await client.callTool({name:'pet_get_state'})).structuredContent
  f.board.payload = payload(16, {29:4,30:6})
  f.board.payload[f.board.payload.length - 26] = 50
  assert(!(await state()).planningBehaviors.includes('play_stress_ball'))
  assert((await state()).planningBehaviors.includes('play_carrot'))
  assert.deepEqual((await play('play_stress_ball')).structuredContent?.accepted, [])
  f.board.payload = payload(16, {29:4,30:2})
  assert.deepEqual((await play('play_stress_ball')).structuredContent?.accepted, [])
  f.board.payload = payload(15, {30:6})
  assert.deepEqual((await play('play_stress_ball')).structuredContent?.accepted, [])
  f.board.payload = payload(16, {30:6,17:2,18:2})
  assert.deepEqual((await play('play_stress_ball')).structuredContent?.accepted, [])
  assert(!f.board.requests.some(r => r.command > 0))
  f.board.payload = payload(16, {30:6})
  const result = await play('play_stress_ball')
  assert.deepEqual(result.structuredContent?.accepted, ['play_stress_ball'])
  assert.deepEqual(f.board.requests.at(-1), {command:33,value:4})
})

test('built-in AI can preempt mid-grooming while a held petting gesture still prevents a write', async t => {
  const f = fixture(t)
  const client = new Client({name:'rabbit-interruption',version:'1'})
  const server = f.mcp.createPetMcp(undefined, undefined, 'rabbit')
  const [c,s] = InMemoryTransport.createLinkedPair()
  t.after(() => Promise.all([client.close(),server.close()]))
  await server.connect(s); await client.connect(c)
  const run = interrupt => client.callTool({name:'pet_perform_sequence',arguments:{steps:[{behavior:'blink'}],interrupt}})
  f.board.payload = payload(13,{1:16})
  assert.deepEqual((await run(false)).structuredContent?.accepted, [])
  assert.deepEqual((await run(true)).structuredContent?.accepted, ['blink'])
  f.board.payload = payload(13,{1:16},[],[90,1])
  assert.deepEqual((await run(true)).structuredContent?.accepted, [])
  assert.deepEqual(f.board.requests.filter(r => r.command > 0).map(r=>r.value), [10])
})

test('owner inputs coalesce, interrupt stale plans and rearm a single idle round', async t => {
  const f = fixture(t)
  const config = new Map()
  class Store { get(k){ return config.get(k) } set(k,v){ config.set(k,v) } }
  const observations = []
  let limitProvider = false
  let timer, pollDevice, stall, expireRequest, deadline, responseSteps, responseCalls, waitingTouch, aborted = false
  let now = 10_000
  const ai = loadModule('../electron/controller/petAi.ts', {
    electron:{safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}},
    'node:timers':{setInterval(fn){pollDevice=fn;return 1},clearInterval(){pollDevice=undefined}},
    'node:timers/promises':{setTimeout(){return new Promise(resolve => {waitingTouch = resolve})}},
    'electron-store':Store,'./petMcp':f.mcp,'./petCareGuide':guide,[pathToCatalog]:catalog,
    '../../src/utils/petPersonality':loadModule('../src/utils/petPersonality.ts')
  }, {
    Date: {now: () => now},
    setTimeout(fn,ms){ timer={fn,ms};return timer }, clearTimeout(){ timer=undefined },
    AbortSignal: { any: AbortSignal.any, timeout(ms) {
      deadline = ms
      const controller = new AbortController()
      expireRequest = () => controller.abort()
      return controller.signal
    } },
    async fetch(_url,options) {
      observations.push(JSON.parse(JSON.parse(options.body).messages[1].content).observation)
      if (limitProvider) return new Response('', {status:429,headers:{'Retry-After':'180'}})
      if (stall) await new Promise((_,reject) => options.signal.addEventListener('abort',()=>{
        aborted=true;reject(Error('aborted'))
      },{once:true}))
      const tool = JSON.parse(options.body).tools[0].function
      const message = responseCalls ? {tool_calls:responseCalls} : responseSteps ? {tool_calls:[{type:'function',function:{
        name:tool.name, arguments:JSON.stringify({steps:responseSteps.map(behavior=>({behavior}))})
      }}]} : {}
      return new Response(JSON.stringify({choices:[{message}]}))
    }
  })
  const flush = () => new Promise(r=>setImmediate(r))
  const done = async () => {
    for(let i=0;i<200 && ai.getPetAi().running;i++) await flush()
    assert(!ai.getPetAi().running)
  }
  const poll = () => pollDevice()
  const runTimer = async () => { now += timer.ms;timer.fn();await done() }
  const latest = () => observations.at(-1).ownerInteractions
  t.after(()=>ai.stopPetAi())
  // The retained ring already contains a previous owner's feed when AI is enabled.
  f.board.events.push([3,1,1,1])
  ai.observePetAiSession(session)
  ai.savePetAi({apiUrl:'http://localhost/v1',model:'fixture',apiKey:'fixture',enabled:true})
  await flush()
  responseSteps = ['rest', 'jump', 'rest', 'rest', 'rest', 'rest']
  await runTimer()
  assert.deepEqual(latest(),[])
  assert.equal(timer.ms, 10_000)
  assert.equal(ai.getPetAiActivity().nextDecisionAt, now + 60_000)

  f.board.payload=payload(6,{},[],[100,1])
  f.board.events.push([18,1,1,3],[18,2,1,3],[18,2,2,3])
  await poll()
  assert.equal(timer.ms, 0)
  responseSteps = ['blink']
  timer.fn()
  for (let i=0;i<200 && !waitingTouch;i++) await flush()
  assert.equal(observations.length,2)
  assert.deepEqual(latest(),[{type:'head_petted',gesture:'cw'},{type:'head_petted',gesture:'ccw'}])
  assert(!f.board.requests.some(r => r.command > 0))
  f.board.events.push([18,2,1,3])
  await poll()
  assert.equal(observations.length,2)
  f.board.payload=payload(6)
  waitingTouch()
  await done()
  assert.equal(f.board.requests.filter(r=>r.command>0).length,1)
  assert.equal(timer.ms, 200)
  responseSteps = ['rest']
  await runTimer()
  assert.deepEqual(latest(),[{type:'head_petted',gesture:'cw'},{type:'head_petted',gesture:'ccw'}])
  assert.equal(observations.at(-1).previousAction, 'blink')
  f.board.requests.length = 0

  // Automatic actions, our MCP feed, toy placement, fruit landing and toy recall do not wake AI.
  const quiet = timer
  f.board.events.push([2,1,0,0],[3,1,2,1],[13,2,2,0],[4,1,1,0],[14,2,1,0])
  await poll()
  ai.observePetOwnerCommand(session,7,2,payload(6))
  assert.equal(timer,quiet)
  f.board.events.push([3,2,1,1],[13,2,1,0])
  await poll()
  await runTimer()
  assert.deepEqual(latest(),[{type:'fruit_queued',fruit:'banana'},{type:'toy_placed',toy:'carrot_toy'}])
  assert.equal(timer.ms,200)

  // A virtual bound key interrupts an in-flight idle inference. Polling its MCP echo cannot duplicate it.
  const beforeFollowUp = observations.length
  stall=true;timer.fn()
  for(let i=0;i<200 && observations.length === beforeFollowUp;i++) await flush()
  assert.equal(observations.length,beforeFollowUp + 1)
  ai.observePetOwnerCommand(session,12,0,payload(6,{19:1}))
  await done()
  assert(aborted)
  stall=false
  f.board.events.push([3,1,2,1])
  await poll()
  await runTimer()
  assert.deepEqual(latest(),[{type:'fruit_queued',fruit:'apple'}])
  ai.observePetOwnerCommand(session,12,0,payload(6,{16:0,19:10,29:2}))
  await runTimer()
  assert.deepEqual(latest(),[{type:'toy_placed',toy:'carrot_toy'}])

  const beforePending = observations.length
  responseSteps = undefined
  f.board.payload = payload(6, {12:58}, [1])
  ai.observePetOwnerCommand(session,2,1,f.board.payload)
  await runTimer()
  assert.equal(observations.length, beforePending)
  assert.equal(ai.getPetAiActivity().message, '食物已在场，等待兔子进食')
  f.board.payload = payload(13, {1:3}, [1])
  ai.observePetOwnerCommand(session,2,1,f.board.payload)
  await runTimer()
  assert.equal(observations.length, beforePending)
  assert.equal(ai.getPetAiActivity().message, '正在进食，保持当前活动')
  assert(!f.board.requests.some(r => r.command > 0))

  f.board.payload = payload(6)
  stall = true
  ai.observePetOwnerCommand(session,2,3,payload(6))
  timer.fn()
  for (let i = 0; i < 200 && observations.length === beforePending; i++) await flush()
  assert.equal(deadline, 4000)
  expireRequest()
  await done()
  assert.match(ai.getPetAiActivity().message, /模型超时.*本地回应/)
  const reactionWrites = f.board.requests.filter(r => r.command > 0)
  assert.equal(reactionWrites.length, 1)
  assert.equal(ai.getPetAiActivity().lastDecision, catalog.petActionLabels[catalog.petActions[reactionWrites[0].value]])
  stall = false

  const sequence = steps => ({type:'function',function:{name:'pet_perform_sequence',arguments:JSON.stringify({steps})}})
  const react = async (...toolCalls) => {
    f.board.requests.length = 0
    responseCalls = toolCalls
    ai.observePetOwnerCommand(session,2,3,payload(6))
    await runTimer()
    return f.board.requests.filter(r => r.command > 0).map(r => r.value)
  }
  assert.deepEqual(await react(
    {type:'function',function:{name:'pet_perform_sequence',arguments:'{'}},
    sequence([{behavior:'eat'},{behavior:'walk',waitMs:2000,durationSeconds:45,untilEnergy:70},{behavior:'blink'}])
  ), [1])
  assert.match(ai.getPetAiActivity().message, /最近决定/)
  const localReaction = await react(sequence([{behavior:'apple'}]))
  assert.equal(localReaction.length,1)
  assert(['blink','gaze_owner','groom_ear','stand_watch'].includes(catalog.petActions[localReaction[0]]))
  assert.match(ai.getPetAiActivity().message, /模型未给出可执行的动作.*本地回应/)
  assert.deepEqual(await react(sequence([{behavior:'rest'},{behavior:'walk'}])), [])

  // Two new inputs cancel an unfinished reaction. The replacement gets the original input once.
  stall = true
  aborted = false
  const beforeBurst = observations.length
  ai.observePetOwnerCommand(session,2,1,payload(13))
  timer.fn()
  for (let i = 0; i < 200 && observations.length === beforeBurst; i++) await flush()
  assert.deepEqual(latest(), [{type:'fruit_queued',fruit:'apple'}])
  ai.observePetOwnerCommand(session,12,0,payload(13,{16:0,19:10,29:2}))
  ai.observePetOwnerCommand(session,2,2,payload(13))
  await done()
  assert(aborted)
  stall = false
  await runTimer()
  assert.deepEqual(latest(), [
    {type:'fruit_queued',fruit:'apple'}, {type:'toy_placed',toy:'carrot_toy'}, {type:'fruit_queued',fruit:'banana'}
  ])

  // New input while a command is reaching the device must not replay the previous interaction.
  f.board.onWrite = () => ai.observePetOwnerCommand(session,2,2,payload(13))
  assert.deepEqual(await react(sequence([{behavior:'walk'}])), [1])
  f.board.onWrite = undefined
  responseCalls = [sequence([{behavior:'rest'}])]
  await runTimer()
  assert.deepEqual(latest(), [{type:'fruit_queued',fruit:'banana'}])
  assert.equal(f.board.requests.filter(r => r.command > 0).length, 1)

  // A 300-second sleep can end early. Replan once from live state and drop the stale next step.
  f.board.payload = payload(13, {13:64})
  responseCalls = [sequence([{behavior:'sleep',durationSeconds:300,untilEnergy:40},{behavior:'walk'}])]
  await runTimer()
  assert.deepEqual(latest(), [{type:'fruit_queued',fruit:'banana'}])
  assert.equal(timer.ms, 1200)
  assert.equal(ai.getPetAiActivity().queue?.next, '睡觉')
  await runTimer()
  assert.equal(timer.ms, 300_000)
  assert.equal(ai.getPetAiActivity().queue?.next, '散步')
  now += 60_000
  f.board.payload = payload(13, {13:60})
  f.board.events.push([16,1,0,0],[2,0,0,0])
  await poll()
  assert.equal(ai.getPetAiActivity().queue, undefined)
  assert.equal(timer.ms, 200)
  responseCalls = [sequence([{behavior:'rest'}])]
  await runTimer()
  assert.equal(observations.at(-1).stats.energy, 40)
  const afterWake = timer
  await poll()
  assert.equal(timer, afterWake)

  // Plan during the interaction and keep the next step queued until the ball is free.
  f.board.payload = payload(14, {17:4,18:2,19:11,30:4})
  ai.observePetOwnerCommand(session,12,0,f.board.payload)
  f.board.events.push([19,4,2,1],[16,1,2,1])
  await poll()
  await runTimer()
  assert.equal(timer.ms, 200)
  responseCalls = [sequence([{behavior:'walk'}])]
  await runTimer()
  assert.deepEqual(latest(), [{type:'toy_played',toy:'stress_ball'}])
  assert.equal(observations.at(-1).activeToy, 'stress_ball')
  assert.equal(ai.getPetAiActivity().queue?.next, '散步')
  const movesBefore = f.board.requests.filter(r => r.command > 0).length
  await runTimer()
  assert.equal(f.board.requests.filter(r => r.command > 0).length, movesBefore)
  f.board.payload = payload(14, {30:4})
  await runTimer()
  assert.equal(f.board.requests.filter(r => r.command > 0).length, movesBefore + 1)

  await t.test('placing a second toy from the app replans while it is still falling', async () => {
    for (const [wireId, toy] of [[4,'stress_ball'], [2,'carrot_toy']]) {
      f.board.payload = payload(16, {30:6})
      if (wireId === 4) f.board.payload[f.board.payload.length - 26] = 30
      else f.board.payload[31] = 30
      ai.observePetOwnerCommand(session, 7, wireId, f.board.payload)
      assert.match(ai.getPetAiActivity().message, /收到互动 · 放下/)
      const previousCalls = observations.length
      await runTimer()
      assert.equal(observations.length, previousCalls)
      assert.equal(timer.ms, 200)
      responseCalls = [sequence([{behavior:'walk'}])]
      await runTimer()
      assert.deepEqual(latest(), [{type:'toy_placed',toy}])
      assert.equal(ai.getPetAiActivity().queue?.next, '散步')
      const pending = timer
      ai.observePetOwnerCommand(session, 7, wireId, payload(16, {30:6 ^ wireId}))
      assert.equal(timer, pending)
    }
  })

  await t.test('owner gestures during provider cooldown produce varied local reactions', async () => {
    f.board.payload = payload(13)
    limitProvider = true
    const initialCalls = observations.length
    for (const [gesture, preferred] of [[0,'面向主人发呆'],[1,'抱耳梳理'],[2,'舔毛']]) {
      const pats = new Set()
      for (let i = 0; i < 3; i++) {
        f.board.events.push([18,gesture,1,3])
        await poll()
        await runTimer()
        const status = ai.getPetAiActivity()
        assert.equal(status.source, '模型限流 · 本地回应')
        pats.add(status.lastDecision)
      }
      assert.deepEqual(pats, new Set([preferred,'眨眼']))
    }
    assert.deepEqual(latest(), [{type:'head_petted',gesture:'tap'}])
    assert.equal(observations.length, initialCalls + 1)
    ai.observePetOwnerCommand(session,12,0,payload(13,{16:0,19:10,29:2}))
    await runTimer()
    assert.equal(observations.length, initialCalls + 1)
    assert(['站起来眺望','散步','眨眼','面向主人发呆'].includes(ai.getPetAiActivity().lastDecision))
  })

  ai.observePetOwnerCommand(session,2,3,payload(6))
  ai.observePetAiSession(null)
  assert.equal(timer,undefined)
})
