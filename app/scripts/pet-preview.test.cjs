const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

function compile(source) {
  return ts.transpileModule(readFileSync(resolve(__dirname, source), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
}
const catalog = {}
vm.runInNewContext(compile('../src/utils/petCatalog.ts'), { exports: catalog })
const outputText = compile('../src/components/screenPage/petItemPreview.ts')
const scene = {}
vm.runInNewContext(compile('../src/components/screenPage/petScene.ts'), { exports: scene })
const lighting = {}
vm.runInNewContext(compile('../src/components/screenPage/petLighting.ts'), { exports: lighting, require: () => scene })
const headPat = {}
vm.runInNewContext(compile('../src/components/screenPage/petHeadPat.ts'), { exports: headPat })

test('ambient light changes within the hour and through midnight', () => {
  assert.equal(scene.sceneDarkness(12, 0), 0)
  assert(scene.sceneDarkness(6, 30) < scene.sceneDarkness(6, 0))
  assert(scene.sceneDarkness(18, 30) > scene.sceneDarkness(18, 0))
  assert(scene.sceneDarkness(18, 30) < scene.sceneDarkness(22, 0))
  assert.equal(scene.sceneDarkness(23, 59), scene.sceneDarkness(0, 0))
})

test('the pendant lights locally and the bed interrupts rays across its opening', () => {
  const room = { hour: 23, minute: 0, season: 0, table: {x:98, y:116}, lamp: {x:222, y:0} }
  const light = (x, y, config = room) => lighting.nurseryLightAt(config, x, y).pendant
  assert(light(222, 80) > 10)
  assert.equal(light(10, 80), 0)
  assert.equal(light(222, 80, {...room, lamp:{x:78, y:0}}), 0)
  assert.equal(light(124, 28, {...room, lamp:{x:124, y:0}}), 0)
  const withBed = {...room, hutch:{x:246, y:142}}
  assert(light(250, 154) > 0)
  assert.equal(light(250, 154, withBed), 0)
  assert(Array.from({length:70}, (_, i) => 178 + i).some(x => light(x, 154, withBed) > 0 && light(x, 154, withBed) < light(x, 154)))
})

test('the window projects a daylight patch that changes direction with time', () => {
  const room = { hour: 9, minute: 0, season: 0, table:{x:98, y:116} }
  const morning = (x) => lighting.nurseryLightAt(room, x, 150).window
  const evening = (x) => lighting.nurseryLightAt({...room, hour:16}, x, 150).window
  assert(morning(193) > morning(106))
  assert(evening(106) > evening(193))
  assert.equal(lighting.nurseryLightAt({...room, hour:23}, 193, 150).window, 0)
})

test('the live floor shadows track each caster and stretch away from a lower pendant', () => {
  const shadow = (x, height, radius, lamp, levels = 12) =>
    lighting.projectFloorShadow(x, height, radius, levels, 23 * 60, lamp)
  for (const [height, radius] of [[26, 15], [18, 9]]) {
    const a = shadow(174, height, radius, {x:144, y:0})
    const moved = shadow(193, height, radius, {x:144, y:0})
    const reversed = shadow(174, height, radius, {x:204, y:0})
    const lower = shadow(174, height, radius, {x:144, y:50})
    assert.equal(moved.x - a.x, 19)
    assert(moved.length > a.length && a.length > 0)
    assert.equal(reversed.length, -a.length)
    assert(lower.length > a.length && lower.rows > a.rows)
    assert.equal(shadow(174, height, radius, {x:144, y:0}, 0), undefined)
    const mixed = (lamp) => lighting.projectFloorShadow(174, height, radius, (12 << 4) | 7, 12 * 60, lamp)
    assert(mixed({x:144, y:35}).length > mixed({x:204, y:35}).length)
    const spans = []
    lighting.drawFloorShadow({ fillRect(x,y,width) { spans.push({x,y,width}) } }, lower)
    assert.equal(spans[0].y, 138)
    assert(spans.at(-1).x > spans[1].x)
  }
})

test('the ball seam rolls clockwise going right and counterclockwise going left', () => {
  function ballAt(travel) {
    const pixels = new Map()
    scene.drawStressBall({ fillStyle: '', fillRect(x, y) {
      pixels.set(x + ',' + y, parseInt(this.fillStyle.slice(1, 3), 16))
    } }, 0, 0, 0, travel)
    return pixels
  }
  const atRest = ballAt(0)
  const toTheRight = ballAt(20)
  const toTheLeft = ballAt(-20)
  assert(atRest.get('-4,-5') < toTheRight.get('-4,-5'))
  assert(toTheRight.get('5,-4') < atRest.get('5,-4'))
  assert(toTheLeft.get('-5,4') < atRest.get('-5,4'))
  assert.deepEqual(ballAt(80), atRest)
})

test('the ball and rabbit move together between device samples in both directions', () => {
  const { stressBallMotion, projectStressBallMotion } = catalog
  for (const [origin, facing] of [[174, 1], [213, -1]]) {
    const sampled = stressBallMotion(origin, facing, 400)
    const next = projectStressBallMotion(sampled.ballX, facing, 400, 460)
    assert.deepEqual(next, stressBallMotion(origin, facing, 460))
    assert.equal((next.ballX - next.x) * facing, 30)
    assert((next.ballX - sampled.ballX) * facing > 0)
    assert.deepEqual(projectStressBallMotion(sampled.ballX, facing, 400, 2250),
      stressBallMotion(origin, facing, 2250))
  }
})

test('rabbit pushes the ball, braces against it on the ground, then steps back', () => {
  const { world, state, tick } = preview(100)
  const energy = state.stats.energy
  assert.equal(world.use(7, catalog.stressBallToy), '')
  for (let i = 0; i < 200 && state.toyPhase !== 2; i++) tick(25)
  assert.equal(state.activeToy, catalog.stressBallToy)
  tick(900)
  assert(state.ballX > 174 && state.ballX - state.x === 30)
  tick(1300)
  assert.equal(state.ballX, 218)
  assert.equal(state.ballX - state.x, 6)
  assert.equal(state.rabbitY, 139)
  assert.equal(catalog.stressBallPhase(state.actionAgeMs).squash, 1)
  tick(600)
  assert.equal(state.ballX - state.x, 6)
  assert.equal(state.ballX, 218)
  tick(2200)
  assert.equal(catalog.stressBallPhase(state.actionAgeMs).clip, 'ball_hug')
  assert.equal(state.ballX - state.x, 6)
  tick(500)
  assert(state.ballX - state.x > 6)
  assert.equal(state.rabbitY, 139)
  tick(350)
  assert.equal(state.activeToy, 0)
  assert.equal(state.ballX, 218)
  assert.equal(state.deployedToys[0], catalog.stressBallToy)
  assert.equal(state.stats.energy, energy - 1)
})

test('placing the ball wakes a happy rabbit after it lands and replay waits for food', () => {
  const { world, state, tick } = preview(100)
  world.use(25, 100)
  world.use(24, 45)
  assert.equal(world.use(3, 2), '')
  for (let i = 0; i < 150 && state.action !== 2; i++) tick(25)
  assert.equal(state.action, 2)
  assert.equal(world.use(7, catalog.stressBallToy), '')
  tick(300)
  assert.equal(state.action, 2)
  tick(400)
  assert.equal(state.activeToy, catalog.stressBallToy)
  assert.equal(state.stats.mood, 100)
  for (let i = 0; i < 300 && state.activeToy; i++) tick(25)

  world.use(23, 80)
  assert.equal(world.use(2, 1), '')
  assert.equal(world.use(11, catalog.stressBallToy), '')
  for (let i = 0; i < 240 && state.activeToy !== catalog.stressBallToy; i++) tick(25)
  assert.equal(state.foods.length, 0)
  assert.equal(state.activeToy, catalog.stressBallToy)
})

test('the carrot and ball can land and be recalled independently', () => {
  const { world, state, tick } = preview(100)
  const { petCarrotToy, stressBallToy } = catalog
  assert.equal(world.use(7, petCarrotToy), '')
  tick(250)
  assert.equal(world.use(7, stressBallToy), '')
  tick(425)
  assert.equal(state.deployedToys[0], petCarrotToy | stressBallToy)
  assert.equal(state.toyDrop, 100)
  assert(state.ballDrop > 0 && state.ballDrop < 100)
  assert.equal(state.activeToy, petCarrotToy)
  assert.equal(world.use(7, stressBallToy), '')
  assert.equal(state.deployedToys[0], petCarrotToy)
  assert.equal(state.activeToy, petCarrotToy)
  assert.equal(world.use(7, stressBallToy), '')
  assert.equal(world.use(7, petCarrotToy), '')
  assert.equal(state.deployedToys[0], stressBallToy)
  assert.equal(state.toyDrop, 100)
  assert(state.ballDrop < 100)
})

test('a happy rabbit revisits deployed toys on its own after a cooldown', () => {
  for (const toy of [2, catalog.stressBallToy]) {
    const { world, state, tick } = preview(100)
    world.use(25, 100)
    assert.equal(world.use(7, toy), '')
    if (toy === catalog.stressBallToy) {
      for (let i = 0; i < 200 && state.activeToy !== toy; i++) tick(25)
      assert.equal(state.activeToy, toy)
      for (let i = 0; i < 300 && state.activeToy === toy; i++) tick(25)
    }
    const affection = state.stats.affection
    for (let i = 0; i < 960; i++) {
      tick(25)
      assert.notEqual(state.activeToy, toy)
    }
    for (let i = 0; i < 1600 && state.activeToy !== toy; i++) tick(25)
    assert.equal(state.activeToy, toy)
    for (let i = 0; i < 300 && state.activeToy === toy; i++) tick(25)
    assert.equal(state.stats.affection, affection)
    assert.equal(state.deployedToys[0], toy)
    assert.equal(world.use(7, toy), '')
    for (let i = 0; i < 2600; i++) {
      tick(25)
      assert.notEqual(state.activeToy, toy)
    }
  }
})

function preview(satiety = 65) {
  let now = 0
  let update
  let bedtime = false
  const context = { exports: {}, require: module => {
    if (module === './petHeadPat') return headPat
    assert.equal(module, '../../utils/petCatalog')
    return catalog
  }, Date: { now: () => now }, window: {
    setInterval(fn) { update = fn; return 1 },
    clearInterval() { update = undefined }
  } }
  vm.runInNewContext(outputText, context)
  const state = { scene: 0, x: 128, action: 1, hutchPosition: { ...catalog.defaultHutchPosition },
    stats: { ...context.exports.previewCare, satiety } }
  const world = context.exports.createPetItemPreview(() => state, on => { bedtime = on })
  world.start()
  function tick(ms) {
    for (let elapsed = 0; elapsed < ms; elapsed += 25) {
      now += 25
      update?.()
    }
  }
  return { world, state, tick, sleeping: () => bedtime }
}

test('a slightly late device sample does not rewind the current animation', () => {
  const t = catalog.createPetActionClock()
  assert.equal(t(6, 100, false, 1000), 100)
  assert.equal(t(6, 100, false, 1240), 340)
  assert.equal(t(6, 327, false, 1240), 340)
  assert.equal(t(6, 327, false, 1280), 367)
  assert.equal(t(6, 350, true, 1285), 367)
  assert.equal(t(6, 350, true, 1350), 367)
  assert.equal(t(6, 40, false, 1380), 40)
})

test('running preview follows one direction and slows to a stop at the edge', () => {
  const { world, state, tick } = preview()
  assert.equal(world.use(3, 6), '')
  tick(500)
  assert.equal(state.facing, 1)
  const before = state.x
  let previous = state.x
  for (let i = 0; state.action === 6 && i < 100; i++) {
    tick(25)
    assert(state.x >= previous && state.x <= catalog.petRunMaxX)
    previous = state.x
  }
  assert(state.x > before)
  assert.equal(state.x, catalog.petRunMaxX)
  assert.notEqual(state.action, 6)
  assert.equal(world.use(3, 6), '')
  tick(150)
  assert.equal(state.facing, -1)
  assert(state.x < catalog.petRunMaxX)
})

test('head strokes overlay bedtime and late detents of the same press earn no extra reward', () => {
  const { world, state, tick, sleeping } = preview(100)
  world.use(3, 2)
  tick(2500)
  assert.ok(sleeping())
  world.use(22, 1)
  assert.equal(state.headPatKind, 1)
  assert.equal(state.headPatRemaining, 1200)
  assert.deepEqual(state.stats, { satiety: 100, energy: 75, mood: 70, affection: 36 })
  tick(1400)
  world.use(22, 4)
  assert.equal(state.headPatKind, 2)
  assert.equal(state.headPatRemaining, 1200)
  assert.equal(state.stats.affection, 36)
  assert.equal(state.action, 2)
  assert.ok(sleeping())
  tick(1200)
  world.use(22, 0)
  assert.equal(state.stats.affection, 37)
  assert.equal(state.stats.satiety, 100)
})

test('a clockwise stroke advances right for both rabbit facings and stops at the edge', () => {
  const animation = {}
  vm.runInNewContext(compile('../src/components/screenPage/petAnimation.ts'), { exports: animation, require(name) {
    if (name === './petHeadPat') return headPat
    if (name.endsWith('.png')) return {}
    return { default: require(name.replace('../../assets/', '../src/assets/')) }
  } })
  function paintedLeft(facing, phase) {
    const skinX = []
    const canvas = { save() {}, restore() {}, translate() {}, scale() {}, fillStyle: '', fillRect(x, _y, w) {
      if (this.fillStyle === '#ffdab7') skinX.push(facing > 0 ? x : -x - w)
    } }
    animation.drawRabbitHeadPat(canvas, 0, 0, facing, 0, 1, phase)
    return Math.min(...skinX)
  }
  for (const facing of [-1, 1]) {
    const positions = [2, 3, 4, 5, 6, 7, 8, 9].map(phase => paintedLeft(facing, phase))
    assert(positions.every((x, index) => index === 0 || x > positions[index - 1]))
  }

  const { world, state } = preview()
  world.use(22, 1)
  assert.equal(state.headPatPhase, 6)
  for (let i = 0; i < 9; i++) world.use(22, 3)
  assert.equal(state.headPatPhase, 9)
  world.use(22, 4)
  assert.equal(state.headPatPhase, 8)
  for (let i = 0; i < 9; i++) world.use(22, 4)
  assert.equal(state.headPatPhase, 2)
})

test('separate taps and prolonged active rubs earn affection while holding still does not', () => {
  const { world, state, tick } = preview()
  world.use(22, 0)
  tick(180)
  world.use(22, 0)
  assert.equal(state.stats.affection, 37)

  world.use(22, 1)
  for (let i = 0; i < 6; i++) {
    tick(500)
    world.use(22, 6)
  }
  assert.equal(state.stats.affection, 38)
  world.use(22, 10)
  assert.equal(state.stats.affection, 39)
  tick(100)
  world.use(22, 11)
  assert.equal(state.stats.affection, 39)
})

test('an alert rabbit stays awake and a held stroke freezes its route to the hutch', () => {
  const {world, state, tick, sleeping} = preview()
  state.stats.energy = 100
  tick(21000)
  assert(!sleeping())
  state.stats.energy = 74
  world.use(3,2)
  tick(275)
  world.use(22,1)
  const x = state.x
  const phase = state.headPatPhase
  tick(450)
  assert.equal(state.x,x)
  assert.equal(state.headPatPhase,phase)
  world.use(22,12)
  assert.equal(state.headPatPhase,6)
  world.use(22,5)
  tick(550)
  assert.notEqual(state.x,x)
})

test('the rabbit kicks forward, turns in the air and lands facing back before fetching a snack', () => {
  const {world, state, tick} = preview()
  assert.deepEqual([0, 50, 80, 100].map(catalog.binkyChance), [4, 14, 29, 44])
  assert.equal(world.use(3, 15), '')
  const origin = state.x
  world.use(2, 1)
  tick(300)
  assert.equal(state.facing, 1)
  assert.ok(state.x > origin)
  tick(400)
  assert.equal(state.action, 15)
  assert.equal(state.facing, -1)
  assert.ok(catalog.binkyMotion(state.actionAgeMs).lift > 0)
  tick(425)
  assert.equal(state.x, origin + 36)
  assert.equal(state.facing, -1)
  assert.equal(catalog.binkyMotion(1125).lift, 0)
  tick(100)
  assert.equal(state.action, 5)
})

test('manual edits set only the chosen stat and reject invalid input', () => {
  const {world, state} = preview()
  for (const [opcode, value] of [[23,0], [24,100], [25,52], [26,83]]) assert.equal(world.use(opcode, value), '')
  assert.ok(world.use(25, 101))
  assert.ok(world.use(25, 3.5))
  assert.deepEqual(state.stats, {satiety:0, energy:100, mood:52, affection:83})
})

test('continuous running spends fullness after 30 seconds and energy after 40 seconds', () => {
  const {world,state,tick} = preview()
  const {energy,satiety} = state.stats
  for(let i=0;i<20;i++){
    state.x = catalog.petRunMinX
    state.facing = 1
    world.use(3,6)
    tick(2000)
    if (i === 14) {
      assert.equal(state.stats.energy,energy)
      assert.equal(state.stats.satiety,satiety-1)
    }
  }
  assert.equal(state.stats.energy,energy-1)
  assert.equal(state.stats.satiety,satiety-1)
})

test('affection stays level during good care and declines after five minutes of poor care', () => {
  const {world, state, tick} = preview(100)
  state.stats.energy = 100
  tick(240000)
  world.changeScene(0) // Owner activity keeps the normal care rules active.
  tick(240000)
  world.changeScene(0)
  tick(119975)
  assert.equal(state.stats.affection, 35)
  tick(25)
  assert.equal(state.stats.affection, 35)
  world.use(25, 30)
  tick(240000)
  world.changeScene(0)
  tick(60000)
  assert.equal(state.stats.affection, 34)
})

test('unattended stats fall while awake, and a head pat restarts the grace period', () => {
  const {world,state,tick} = preview(100)
  state.stats.energy = 100
  tick(catalog.petCareGraceMs - 25)
  const before = {...state.stats}
  tick(2 * catalog.petUnattendedDecayMs)
  assert.deepEqual(state.stats, {
    satiety: before.satiety - 2, energy: before.energy - 1,
    mood: before.mood - 2, affection: before.affection - 2
  })
  world.use(22, 0)
  const treated = {...state.stats}
  tick(25)
  assert.deepEqual(state.stats, treated)
  tick(120_000)
  assert.equal(state.stats.mood, treated.mood)
  assert.equal(state.stats.affection, treated.affection)
})

test('sleep restores one energy point every thirty seconds and petting does not reset it', () => {
  const {world,state,tick} = preview(100)
  state.stats.energy = 40
  assert.equal(world.use(3, 2), '')
  for (let i = 0; state.action !== 2 && i < 200; i++) tick(25)
  assert.equal(state.action, 2)
  assert.equal(state.stats.energy, 40)
  tick(29_975)
  assert.equal(state.stats.energy, 40)
  assert.equal(world.use(22, 0), '')
  assert.ok(state.headPatRemaining > 0)
  tick(25)
  assert.equal(state.stats.energy, 41)
  tick(30_000)
  assert.equal(state.stats.energy, 42)
})
test('an awake rabbit naturally daydreams for fifteen seconds and gazes for eight', () => {
  const {world,state,tick} = preview()
  state.stats.energy = 100
  tick(6000)
  assert.equal(state.action, 8)
  const x = state.x
  tick(catalog.petDaydreamMs - 25)
  assert.equal(state.action, 8)
  assert.equal(state.x, x)
  tick(25)
  assert.notEqual(state.action, 8)
  world.changeScene(1)
  assert.equal(world.use(3, 12), '')
  tick(catalog.petGazeOwnerMs - 25)
  assert.equal(state.action, 12)
  tick(25)
  assert.notEqual(state.action, 12)
})

test('each grooming action stays in place and completes without an interaction reward', () => {
  const {world, state, tick} = preview()
  for (const [id, duration] of [[16, 2500], [17, 3000]]) {
    const before = { ...state.stats }, x = state.x
    assert.equal(world.use(3, id), '')
    tick(duration - 25)
    assert.equal(state.action, id)
    tick(25)
    assert.equal(state.action, 0)
    assert.equal(state.x, x)
    assert.deepEqual(state.stats, before)
  }
})

test('the nursery table has a fixed approach and paw contact without a care reward', () => {
  const {world,state,tick} = preview()
  assert.ok(world.use(3,14))
  world.changeScene(1)
  const before = {...state.stats}
  assert.equal(world.use(3,14),'')
  assert.equal(state.activeToy,3)
  tick(1700)
  assert.equal(state.action,14)
  assert.equal(state.x,98)
  assert.equal(state.rabbitY,116)
  assert.equal(state.facing,-1)
  tick(4200)
  assert.equal(state.activeToy,0)
  assert.equal(state.rabbitY,139)
  assert.deepEqual(state.stats,before)
})

test('each snack lands independently and surplus food waits until the rabbit is hungry', () => {
  const { world, state, tick } = preview()
  for (const id of [1, 1, 2, 3]) world.use(2, id)
  assert.equal(new Set(state.foods.map(f => f.x)).size, 4)
  tick(325)
  assert.equal(state.foods[0].y, Math.floor(-9 + 69 * .5 * 1.5))
  tick(12000)
  assert.equal(state.stats.satiety, 100)
  assert.equal(state.stats.mood, 79)
  assert.equal(state.stats.affection, 38)
  assert.equal(state.foods.length, 1)
  assert.equal(state.foods[0].stage, 1)
  // Near-full rabbits leave surplus food on the ground.
  state.stats.energy = 100
  tick(60000)
  assert.equal(state.scene, 0)
  assert.equal(state.stats.satiety, 99)
  assert.equal(state.stats.affection, 38)
  assert.equal(state.foods.length, 1)
  state.stats.satiety = 89
  tick(4000)
  assert.equal(state.stats.affection, 39)
  assert.equal(state.foods.length, 0)
})

test('a full rabbit stays asleep with food nearby and wakes when hungry', () => {
  const { world, state, tick, sleeping } = preview(100)
  world.use(3, 2)
  tick(2300)
  assert.equal(state.scene, 1)
  assert.equal(state.action, 2)
  world.use(2, 1)
  tick(3200)
  assert.ok(sleeping())
  assert.equal(state.foods[0].stage, 1)
  tick(60000)
  assert.equal(state.foods.length, 1)
  state.stats.satiety = 89
  tick(4000)
  assert.equal(state.foods.length, 0)
  assert.equal(state.stats.satiety, 100)
  assert.ok(!sleeping())
})

test('switching rooms interrupts a bite without consuming or rewarding it twice', () => {
  const { world, state, tick } = preview()
  world.use(2, 1)
  for (let i = 0; i < 120 && state.foods[0].stage !== 2; i++) tick(25)
  assert.equal(state.foods[0].stage, 2)
  world.changeScene(1)
  tick(1000)
  assert.equal(state.stats.satiety, 65)
  world.changeScene(0)
  assert.equal(state.foods.length, 1)
  tick(1500)
  assert.equal(state.foods.length, 0)
  assert.equal(state.stats.satiety, 77)
})

test('completed toy interactions and gestures reward once each, recalled toys do not', () => {
  const { world, state, tick } = preview()
  world.use(7, 2)
  tick(300)
  assert.equal(state.toyDrop, 46)
  world.use(7, 2)
  tick(3000)
  assert.equal(state.deployedToys[0], 0)
  assert.equal(state.stats.mood, 70)
  world.use(7, 2)
  tick(4000)
  assert.equal(state.deployedToys[0], 2)
  assert.equal(state.activeToy, 0)
  assert.equal(state.stats.energy, 74)
  assert.equal(state.stats.mood, 76)
  world.use(11, 2)
  tick(2600)
  world.use(15, 0)
  tick(7000)
  assert.equal(state.stats.energy, 85)
  assert.equal(state.stats.mood, 82)
  world.use(3, 11)
  tick(2100)
  assert.equal(state.stats.mood, 78)
  world.use(3, 12)
  tick(catalog.petGazeOwnerMs)
  assert.equal(state.stats.mood, 78)
  assert.equal(state.stats.affection, 37)
})

test('the hutch moves independently of the carrot, including during approach and rest', () => {
  const { world, state, tick, sleeping } = preview()
  world.changeScene(1)
  world.use(7, 2)
  tick(4000)
  assert.equal(state.deployedToys[1], 2)
  world.use(14, 255 | (120 << 9))
  const approachStartX = state.x
  world.use(3, 2)
  tick(450)
  assert.ok(state.x > approachStartX && state.x < 255)
  assert.ok(state.rabbitY < 139 && state.rabbitY > 120)
  const startY = state.rabbitY
  world.use(14, 130 | (160 << 9))
  tick(150)
  assert.ok(state.rabbitY > startY)
  tick(1500)
  assert.deepEqual([state.x, state.rabbitY], [130, 160])
  assert.ok(sleeping())
  world.use(7, 2)
  assert.equal(state.deployedToys[1], 0)
  assert.ok(sleeping())
  world.use(14, 41 | (69 << 9))
  assert.deepEqual([state.x, state.rabbitY], [41, 69])
  assert.ok(world.use(14, 281 | (68 << 9)))
  assert.deepEqual([state.x, state.rabbitY], [41, 69])
  world.use(14, 280 | (167 << 9))
  assert.deepEqual([state.x, state.rabbitY], [280, 167])
  world.use(15, 0)
  assert.ok(sleeping())
  world.use(3, 0)
  assert.equal(state.rabbitY, 139)
  assert.equal(state.hutchPosition.x, 280)
  const energyBeforeRest = state.stats.energy
  world.use(15, 0)
  tick(5500)
  assert.equal(state.activeToy, 0)
  assert.equal(state.stats.energy, energyBeforeRest + 12)
  assert.equal(state.deployedToys[1], 0)
})
