// The array positions are action and scene IDs on the USB wire. Append new IDs.
export const petCareGraceMs = 300_000
export const petUnattendedDecayMs = 120_000
export const petSleepRecoveryMs = 30_000
export const petUnattendedEnergyDecayMs = 240_000
export const petToyEnergyCost = 1
export const petRunDurationMs = 2300
export const petRunMinX = 46
export const petRunMaxX = 274
const petRunBrakeDistance = 24
export const petRunBoundary = (facing: number) => facing < 0 ? petRunMinX : petRunMaxX
export function petRunFacing(x: number, facing: number) {
  return Math.abs(petRunBoundary(facing) - x) <= petRunBrakeDistance ? -facing : facing
}
export function petRunPosition(x: number, facing: number, elapsedMs: number) {
  const boundary = petRunBoundary(facing)
  const distance = Math.abs(boundary - x)
  const speed = 30 + 80 * Math.min(1, distance / petRunBrakeDistance)
  return x + facing * Math.min(distance, Math.max(0, elapsedMs) * speed / 1000)
}

export function createPetActionClock() {
  let action: number | undefined
  let wireAge: number | undefined
  let sampleAt = 0
  let renderedAge = 0
  let previousAt = 0
  return (nextAction: number, nextWireAge: number | undefined, paused: boolean, now: number) => {
    const restarted = action !== nextAction || (nextWireAge !== undefined && wireAge !== undefined && nextWireAge < wireAge)
    if (restarted) renderedAge = nextWireAge ?? 0
    if (restarted || nextWireAge !== wireAge) sampleAt = now
    if (nextWireAge !== undefined) {
      if (paused) sampleAt = now
      renderedAge = Math.max(renderedAge, nextWireAge + (paused ? 0 : now - sampleAt))
    } else if (!restarted && !paused) renderedAge += now - previousAt
    previousAt = now
    action = nextAction
    wireAge = nextWireAge
    return renderedAge
  }
}
export const petDaydreamMs = 15_000
export const petGazeOwnerMs = 8_000
export const petAutoSleepIdleMs = 45_000
export const petAutoSleepEnergy = 40
export const petRecoveredEnergy = 70
export const petAutoToyMinMs = 25_000
export const petAutoToySpreadMs = 20_000
export const petAutoToyOwnerQuietMs = 10_000
export const timedPetActions = ['sleep', 'daydream', 'gaze_owner', 'groom_fur', 'groom_ear'] as const
export const petTimedActionCommand = 27
export const petLampCommand = 28
export const petToggleLampCommand = 32
export const petLampGeneration = 12
export const petLampInstalledFlag = 4
const petLampManualFlag = 8
const petLampLitFlag = 16
export const petWarehouseGeneration = 13
export const petBallGeneration = 14
export const petMultiToyGeneration = 15
export const petAutonomousToyGeneration = 16
export const petAutonomousToyCommand = 33
export const petCarrotToy = 2
export const petCarrotX = 103
export const stressBallItem = 11
export const stressBallToy = 4
export const petWarehouseBytes = 17
export const petBuySnackCommand = 31
export const petSnackPack = 5
export const petSnackPrice = 10
export const petMaxStock = 99
export const petMaxCoins = 9999
export const petOwnedCarrot = 1
export const petStarterItems = 15
export const petLampIsLit = (hour: number) => hour < 6 || hour >= 19
export function petLampState(flags: number, hour: number) {
  const installed = Boolean(flags & petLampInstalledFlag)
  const manual = Boolean(flags & petLampManualFlag)
  return { installed, manual, lit: installed && (manual ? Boolean(flags & petLampLitFlag) : petLampIsLit(hour)) }
}
export const petMaxDurationSeconds = 300

export const petActions = ['idle', 'walk', 'sleep', 'eat', 'fall', 'fetch', 'run', 'jump', 'daydream', 'flee', 'blink', 'trip_angry', 'gaze_owner', 'stand_watch', 'inspect_table', 'binky', 'groom_fur', 'groom_ear'] as const
export const playableActions = ['idle', 'blink', 'walk', 'run', 'jump', 'sleep', 'daydream', 'eat', 'flee', 'trip_angry', 'gaze_owner', 'stand_watch', 'inspect_table', 'binky', 'groom_fur', 'groom_ear'] as const
export const petActionLabels: Record<typeof petActions[number], string> = {
  idle: '待机', walk: '散步', sleep: '睡觉', eat: '吃东西', fall: '水果掉落', fetch: '捡水果',
  run: '奔跑', jump: '跳跃', daydream: '做白日梦', flee: '受惊逃跑', blink: '眨眼',
  trip_angry: '绊脚生气', gaze_owner: '面向主人发呆', stand_watch: '站起来眺望', inspect_table: '趴桌边看看', binky: '兔子舞', groom_fur: '舔毛', groom_ear: '抱耳梳理'
}
export const petStats = [
  { id: 'satiety', command: 23, label: '饱食度' },
  { id: 'energy', command: 24, label: '精神值' },
  { id: 'mood', command: 25, label: '心情值' },
  { id: 'affection', command: 26, label: '好感度' }
] as const

// Flash journals and all supported USB generations encode the second stat as fatigue.
export const invertPetEnergy = (value: number) => 100 - value

export function isStatCommand(command: number) {
  return Number.isInteger(command) && command >= 23 && command <= 26
}
export function isStatValue(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 100
}

export const petScenes = ['garden', 'nursery'] as const
export type PetScene = typeof petScenes[number]
export const petSceneLabels: Record<typeof petScenes[number], string> = { garden: '花园', nursery: '宝宝房' }

export const petFruitIds = ['apple', 'banana', 'orange', 'grape', 'strawberry', 'pear', 'cherry', 'watermelon'] as const
export const petOutOfStockStatus = 6
export const petFruitLabels: Record<typeof petFruitIds[number], string> = {
  apple: '苹果', banana: '香蕉', orange: '橙子', grape: '葡萄', strawberry: '草莓', pear: '梨', cherry: '樱桃', watermelon: '西瓜'
}

export function petFruitStockMessage(fruit: typeof petFruitIds[number]) {
  return petFruitLabels[fruit] + '库存已用完，可在商店补货。'
}

export const hutchBounds = { minX: 41, maxX: 280, minY: 69, maxY: 167 } as const
export const defaultHutchPosition = { x: 246, y: 142 } as const
export const petFurniture = [
  { id: 'hutch', label: '兔窝', command: 14, generation: 4, ownedFlag: 2, bounds: hutchBounds, position: defaultHutchPosition,
    offset: { x: -41, y: -69 }, size: { width: 81, height: 74 } },
  { id: 'table', label: '玩具桌', command: 29, generation: petWarehouseGeneration, ownedFlag: 4,
    bounds: { minX: 91, maxX: 244, minY: 70, maxY: 155 }, position: { x: 98, y: 116 },
    offset: { x: -91, y: -50 }, size: { width: 76, height: 61 } },
  { id: 'lamp', label: '挂灯', command: 30, generation: petWarehouseGeneration, ownedFlag: 8,
    bounds: { minX: 13, maxX: 307, minY: 0, maxY: 92 }, position: { x: 222, y: 0 },
    offset: { x: -13, y: 0 }, size: { width: 26, height: 33 } }
] as const
export type PetFurniture = typeof petFurniture[number]
export type PetFurnitureId = PetFurniture['id']
export type PetPosition = { x: number; y: number }
export type PetWarehouse = { coins: number; snacks: number[]; owned: number }
export const newPetWarehouse = (): PetWarehouse => ({ coins: 100, snacks: petFruitIds.map(() => 8), owned: petStarterItems })

export function furniturePositionValid(item: PetFurniture, x: number, y: number) {
  const { minX, maxX, minY, maxY } = item.bounds
  return Number.isInteger(x) && Number.isInteger(y) && x >= minX && x <= maxX && y >= minY && y <= maxY
}

export function readPetWarehouse(p: Uint8Array, generation: number) {
  if (generation < petWarehouseGeneration || generation > petAutonomousToyGeneration || p.length <= petWarehouseBytes) return undefined
  const at = p.length - 1 - petWarehouseBytes
  const word = (offset: number) => p[at + offset] | (p[at + offset + 1] << 8)
  const table = { x: word(0), y: p[at + 2] }
  const lamp = { x: word(3), y: p[at + 5] }
  const warehouse = { coins: word(6), snacks: Array.from(p.subarray(at + 8, at + 16)), owned: p[at + 16] }
  if (!furniturePositionValid(petFurniture[1], table.x, table.y) || !furniturePositionValid(petFurniture[2], lamp.x, lamp.y) ||
      warehouse.coins > petMaxCoins || warehouse.owned > petStarterItems || warehouse.snacks.length !== petFruitIds.length ||
      warehouse.snacks.some(count => count > petMaxStock)) return undefined
  return { warehouse, table, lamp }
}
export const petDecorations = [
  { id: 'rabbit_hutch', itemId: 9, wireId: 1, kind: 'decoration', minGeneration: 2, scenes: ['nursery'],
    label: '兔窝', description: '走进宝宝房的兔窝，蜷起来小憩片刻。' }
] as const
export const petToys = [
  { id: 'carrot_toy', itemId: 10, wireId: petCarrotToy, kind: 'toy', minGeneration: 3, scenes: petScenes,
    label: '胡萝卜玩具', description: '走近胡萝卜，用鼻尖推着玩。' },
  { id: 'stress_ball', itemId: stressBallItem, wireId: stressBallToy, kind: 'toy', minGeneration: petBallGeneration, scenes: petScenes,
    label: '兔兔解压球', description: '兔兔会用鼻尖推球，再用前爪抱住球、趴一会儿。' }
] as const
export const petRoomItems = [...petDecorations, ...petToys] as const

export function toysForScene(scene: PetScene | null, generation: number) {
  return petRoomItems.filter(item => (item.kind === 'toy' || generation < 4) &&
    item.minGeneration <= generation && item.scenes.some(value => value === scene))
}

export const petItems = [
  ...petFruitIds.map((id, index) => ({
    id, itemId: index + 1, wireId: index + 1, minGeneration: 1, kind: 'fruit' as const,
    label: petFruitLabels[id], description: '投喂一份' + petFruitLabels[id] + '。'
  })),
  ...petRoomItems
]

// Earlier firmware exposed the hutch through the toy API. Keep that input spelling available.
export type PetToyId = typeof petRoomItems[number]['id']
export const petToyIds = petRoomItems.map(item => item.id) as [PetToyId, ...PetToyId[]]
export const petToyPhases = ['idle', 'approaching', 'using'] as const
export const stressBall = {
  x: 174, y: 127, contact: 30, embrace: 6, travel: 44,
  push: 1500, reach: 550, stepIn: 400, hug: 3250, release: 500, liftOff: 125,
} as const

export function stressBallPhase(age: number) {
  const { push, reach, hug, liftOff } = stressBall
  const hold = push + reach
  const release = hold + hug
  if (age < push) return { clip: 'walk', elapsed: age, squash: 0 } as const
  if (age < hold) return { clip: 'ball_reach', elapsed: age - push, squash: age < hold - 125 ? 0 : 1 } as const
  if (age < release) return { clip: 'ball_hug', elapsed: age - hold, squash: 1 } as const
  return { clip: 'ball_release', elapsed: age - release, squash: age < release + liftOff ? 1 : 0 } as const
}

export function stressBallMotion(origin: number, facing: number, age: number) {
  const { push, stepIn, liftOff, release, contact, embrace, travel } = stressBall
  const { clip, elapsed } = stressBallPhase(age)
  const ballX = origin + facing * Math.trunc(travel * Math.min(age, push) / push)
  const gap = contact - embrace
  const stepBack = Math.max(0, Math.min(elapsed, release) - liftOff)
  const distance = clip === 'walk' ? contact
    : clip === 'ball_reach' ? contact - Math.trunc(gap * Math.min(elapsed, stepIn) / stepIn)
    : clip === 'ball_hug' ? embrace : embrace + Math.trunc(gap * stepBack / (release - liftOff))
  return { ballX, x: ballX - facing * distance, y: 139 }
}

export function projectStressBallMotion(ballX: number, facing: number, sampleAge: number, frameAge: number) {
  const observedTravel = stressBallMotion(0, facing, sampleAge).ballX
  return stressBallMotion(ballX - observedTravel, facing, frameAge)
}

export function readStressBallX(p: Uint8Array, generation: number) {
  if (generation < petBallGeneration) return undefined
  const at = p.length - 7 - petWarehouseBytes
  return p[at] | p[at + 1] << 8
}

export function readStressBallDrop(p: Uint8Array, generation: number, otherRoom = false) {
  if (generation < petMultiToyGeneration) return undefined
  return p[p.length - 9 - petWarehouseBytes + Number(otherRoom)]
}
export const petFoodStages = ['falling', 'landed', 'eating'] as const
export const petRubRewardMs = 3000
export const petHeadGestures = ['tap', 'cw', 'ccw'] as const
// 3/4 continue a held clockwise/counterclockwise stroke without granting a second reward.
export function isHeadPetInput(value: number) {
  return Number.isInteger(value) && value >= 0 && (value <= 6 || (value >= 8 && value < 24))
}

function validFoodEntries(p: Uint8Array, start: number, end: number) {
  for (let i = start; i < end; i += 6) {
    const x = p[i + 1] | (p[i + 2] << 8)
    const rawY = p[i + 3] | (p[i + 4] << 8)
    const y = rawY >= 0x8000 ? rawY - 0x10000 : rawY
    if (!p[i] || p[i] > petFruitIds.length || x >= 320 || y < -9 || y > 129 || p[i + 5] >= petFoodStages.length) return false
  }
  return true
}

// Control state lengths include all visible foods; reject partial SPI/USB snapshots.
export function petStateGeneration(p: Uint8Array) {
  if (p.length === 12) return 1
  if (p.length === 19) return 2
  if (p.length < 33 || p[32] > 8) return 0
  const endOfFoods = 33 + 6 * p[32]
  const roomEnd = endOfFoods + 10 + 6 * p[endOfFoods + 9]
  const danceSupported = p.length === roomEnd + 3 && (p[roomEnd + 2] === 8 || p[roomEnd + 2] === 9 || p[roomEnd + 2] === 10)
  const revision = p[p.length - 1]
  const multiToy = revision >= petMultiToyGeneration && revision <= petAutonomousToyGeneration &&
    p.length === roomEnd + 9 + petWarehouseBytes
  const ball = multiToy || revision === petBallGeneration && p.length === roomEnd + 7 + petWarehouseBytes
  const ballOffset = roomEnd + (multiToy ? 2 : 0)
  const ballX = ball ? readStressBallX(p, revision)! : 0
  const hasWarehouse = (ball && ballX >= 46 && ballX <= 274 ||
    revision === petWarehouseGeneration && p.length === roomEnd + 5 + petWarehouseBytes) && Boolean(readPetWarehouse(p, revision))
  if (multiToy && (!hasWarehouse || p[roomEnd] > 100 || p[roomEnd + 1] > 100)) return 0
  const timingSupported = (hasWarehouse || p.length === roomEnd + 5 &&
    (p[p.length - 1] === 11 || p[p.length - 1] === petLampGeneration)) &&
    (p[ballOffset + (ball ? 2 : 0)] | p[ballOffset + (ball ? 3 : 1)] << 8) <= petMaxDurationSeconds
  const tableSupported = timingSupported || danceSupported || p.length === roomEnd + 1 && p[roomEnd] === 7
  const layoutEnd = tableSupported ? roomEnd : p.length
  const tailLength = layoutEnd - endOfFoods
  if ((tailLength !== 0 && tailLength !== 4 && tailLength !== 6 && tailLength < 10) ||
      p[16] >= petScenes.length || p[17] > (ball ? stressBallToy : tableSupported ? 3 : 2) || p[18] >= petToyPhases.length ||
      p.subarray(19, 27).some(id => id > (ball ? stressBallItem : 10)) ||
      p[28] > 59 || [p[29], p[30]].some(id => multiToy ? (id & ~(petCarrotToy | stressBallToy)) !== 0
        : id > 2 && !(ball && id === stressBallToy)) || p[31] > 100) return 0
  if (!validFoodEntries(p, 33, endOfFoods)) return 0
  if (tailLength === 0) return 3
  const x = p[endOfFoods] | (p[endOfFoods + 1] << 8)
  const y = p[endOfFoods + 2]
  if (p[29] === 1 || p[30] === 1 || !isHutchPosition(x, y) ||
      p[endOfFoods + 3] < hutchBounds.minY || p[endOfFoods + 3] > hutchBounds.maxY) return 0
  if (tailLength === 4) return 4
  const remaining = p[endOfFoods + 4], kind = p[endOfFoods + 5]
  if (remaining > 120 || kind >= petHeadGestures.length || (!remaining && kind !== 0)) return 0
  if (tailLength >= 10) {
    const count = p[endOfFoods + 9]
    return count <= 8 && tailLength === 10 + count * 6 && p[endOfFoods + 6] < 12 &&
      p[endOfFoods + 7] < 8 && p[endOfFoods + 8] <= 100 && validFoodEntries(p, endOfFoods + 10, layoutEnd) ? (timingSupported ? p[p.length - 1] : danceSupported ? p[roomEnd + 2] : tableSupported ? 7 : 6) : 0
  }
  return 5
}

export function isHutchPosition(x: number, y: number) {
  return Number.isInteger(x) && Number.isInteger(y) &&
    x >= hutchBounds.minX && x <= hutchBounds.maxX && y >= hutchBounds.minY && y <= hutchBounds.maxY
}

export const binkyDuration = 1125
export const binkyChance = (mood: number) => 4 + Math.floor(mood * mood / 250)
export function binkyMotion(age: number) {
  const t = Math.min(687, Math.max(0, age - 125))
  return { travel: Math.floor(t * 36 / 687), lift: Math.floor(96 * t * (687 - t) / (687 * 687)), facing: age >= 500 ? -1 : 1 }
}
