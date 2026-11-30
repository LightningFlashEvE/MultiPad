import type { PetState } from './petDisplay'
import { moveRubIndex, rubCenter } from './petHeadPat'
import { petRubRewardMs, isStatValue, petStats, binkyChance, binkyDuration, binkyMotion, defaultHutchPosition, isHutchPosition, petFurniture,
  petRunBoundary, petRunDurationMs, petRunFacing, petRunPosition, stressBall, stressBallMotion, stressBallToy,
  petCareGraceMs, petUnattendedDecayMs, petSleepRecoveryMs, petUnattendedEnergyDecayMs, petToyEnergyCost,
  petLampCommand, petToggleLampCommand, petLampIsLit, petDaydreamMs,
  petGazeOwnerMs, petAutoSleepIdleMs, petAutoSleepEnergy, petRecoveredEnergy,
  petAutoToyMinMs, petAutoToySpreadMs, petAutoToyOwnerQuietMs, petCarrotToy, petCarrotX } from '../../utils/petCatalog'

export const previewCare = { satiety: 65, energy: 75, mood: 70, affection: 35 }
type Food = { id: number; x: number; droppedAt: number }
type RoomToy = typeof petCarrotToy | typeof stressBallToy
type Room = { placed: number; ballX: number; droppedAt: Record<RoomToy, number>; awaitingPlay: number;
  lastToy: RoomToy | 0; foods: Food[] }
type FoodActivity = { target: number; eatingAt?: number }
type RoomActivity = { item: 1 | 2 | 3 | 4; bedtime: boolean; usingAt?: number; gardenFood: boolean; ball?: { origin: number; facing: number };
  fromX: number; fromY: number; walkStart: number; wakeEnergy: number; autonomous?: boolean }

const fallMs = 650
const clampStat = (value: number) => Math.max(0, Math.min(value, 100))
const emptyRoom = (): Room => ({ placed: 0, ballX: stressBall.x, droppedAt: { [petCarrotToy]: 0, [stressBallToy]: 0 },
  awaitingPlay: 0, lastToy: 0, foods: [] })

export function createPetItemPreview(state: () => PetState, setBedtime: (enabled: boolean) => void, onSnackEaten?: () => void) {
  const rooms = [emptyRoom(), emptyRoom()]
  let food: FoodActivity | undefined
  let play: RoomActivity | undefined
  let danceOrigin = 0, danceDirection = 1
  let gesture: { action: number; until: number } | undefined
  let timer: number | undefined
  let lastTick = 0
  let leavingTable = false
  let nextLook = 6000
  let looks = 0
  let time = 0
  let lastInput = 0
  let lastOwnerInput = 0
  let nextAutoPlayAt = petAutoToyMinMs
  let unattendedMs = 0
  let lastPatReward = 0
  let patUntil = 0
  let rubIndex = rubCenter
  let metabolism = 0
  let bondMs = 0
  let energyMs = 0
  let exerciseMs = 0
  let wasSleeping = false

  function bondDeclining(stats: typeof previewCare) {
    return stats.affection > 0 && (stats.satiety <= 25 || stats.mood <= 30 || stats.energy <= 20)
  }

  function reward(satiety: number, energy: number, mood: number, affection: number) {
    const stats = state().stats!
    const previous = bondDeclining(stats)
    stats.satiety = clampStat(stats.satiety + satiety)
    stats.energy = clampStat(stats.energy + energy)
    stats.mood = clampStat(stats.mood + mood)
    stats.affection = clampStat(stats.affection + affection)
    if (previous !== bondDeclining(stats)) bondMs = 0
  }

  function startBinky() {
    danceOrigin = state().x
    danceDirection = danceOrigin < 82 ? 1 : danceOrigin > 238 ? -1 : state().facing ?? 1
    gesture = { action: 15, until: time + binkyDuration }
  }

  function move(target: number, distance: number) {
    const pet = state()
    pet.x += Math.sign(target - pet.x) * Math.min(Math.abs(target - pet.x), distance)
    return pet.x === target
  }

  function switchRoom(scene: number) {
    if (scene === state().scene) return
    leavingTable = false
    state().scene = scene
    state().rabbitY = 139
    play = undefined
    food = undefined
    gesture = undefined
  }

  function place(room: Room, toy: RoomToy) {
    if (room.placed & toy) {
      if (play?.item === toy) play = undefined
      room.placed &= ~toy
      room.awaitingPlay &= ~toy
    } else {
      room.placed |= toy
      room.awaitingPlay |= toy
      room.droppedAt[toy] = time
      if (toy === stressBallToy) room.ballX = stressBall.x
    }
    deferAutoPlay()
  }

  const dropProgress = (room: Room, toy: RoomToy) => room.placed & toy
    ? Math.min(100, Math.floor((time - room.droppedAt[toy]) * 100 / fallMs)) : 100

  function publishRoomToys(pet: PetState, room: Room) {
    if (rooms.some((r, index) => r.placed !== pet.deployedToys?.[index])) pet.deployedToys = rooms.map(r => r.placed)
    pet.toyDrop = dropProgress(room, petCarrotToy)
    pet.ballDrop = dropProgress(room, stressBallToy)
    pet.ballX = room.ballX
  }

  function startActivity(item: 1 | 2 | 3 | 4, bedtime = false, gardenFood = false, wakeEnergy = 95): RoomActivity {
    play = { item, bedtime, gardenFood, wakeEnergy, fromX: state().x, fromY: state().rabbitY ?? 139, walkStart: time }
    if (item === stressBallToy) {
      const origin = rooms[state().scene].ballX
      play.ball = { origin, facing: origin <= stressBall.x ? 1 : -1 }
    }
    return play
  }

  function deferAutoPlay() {
    nextAutoPlayAt = time + petAutoToyMinMs + Math.floor(Math.random() * (petAutoToySpreadMs + 1))
  }

  function startRoomToy(room: Room, toy: RoomToy, autonomous = false) {
    room.awaitingPlay &= ~toy
    room.lastToy = toy
    if (toy === stressBallToy) state().rabbitY = 139
    startActivity(toy).autonomous = autonomous
    deferAutoPlay()
  }

  function visitHutch(bedtime: boolean, automatic = false) {
    const gardenFood = state().scene === 0 && rooms[0].foods.length > 0
    switchRoom(1)
    startActivity(1, bedtime, gardenFood, automatic ? petRecoveredEnergy : 95)
  }

  function updateEnergy(sleeping: boolean, dt: number, awakeRate: number) {
    if (wasSleeping !== sleeping) energyMs = 0
    wasSleeping = sleeping
    energyMs += dt * (sleeping ? 1 : awakeRate)
    const interval = sleeping ? petSleepRecoveryMs : petUnattendedEnergyDecayMs
    const steps = Math.floor(energyMs / interval)
    if (steps) { reward(0, sleeping ? steps : -steps, 0, 0); energyMs %= interval }
  }

  function updateCare(pet: PetState, stats: typeof previewCare, dt: number) {
    if (bondDeclining(stats)) {
      bondMs += dt
      if (bondMs >= 300_000) {
        bondMs -= 300_000
        reward(0, 0, 0, -1)
      }
    }
    let exertion = 0
    if (!pet.headPatRemaining) {
      if (pet.action === 1 || pet.action === 5) exertion = 1
      if ([6, 7, 9, 15].includes(pet.action)) exertion = 2
    }
    updateEnergy(pet.action === 2 && !!play?.bedtime, dt, 2 * (1 + exertion))
    exerciseMs += dt * exertion
    const cost = Math.floor(exerciseMs / 60_000)
    if (cost) { reward(-cost, 0, 0, 0); exerciseMs %= 60_000 }
    metabolism += dt
    if (metabolism >= 60_000) {
      reward(-1, 0, stats.satiety < 25 || stats.energy < 15 ? -1 : 0, 0)
      metabolism %= 60_000
    }
  }

  function update() {
    const now = Date.now()
    const dt = Math.max(0, Math.min(now - lastTick, 60_000))
    lastTick = now
    time += dt
    const pet = state()
    const stats = pet.stats ??= { ...previewCare }
    pet.headPatRemaining = Math.max(0, patUntil - time)
    const unattended = time - lastOwnerInput >= petCareGraceMs
    if (unattended) {
      const sleeping = pet.action === 2 && !!play?.bedtime
      metabolism = exerciseMs = bondMs = 0
      updateEnergy(sleeping, dt, 1)
      unattendedMs += dt
      if (unattendedMs >= petUnattendedDecayMs) {
        unattendedMs -= petUnattendedDecayMs
        reward(-1, 0, -1, -1)
      }
    } else {
      unattendedMs = 0
      updateCare(pet, stats, dt)
    }

    if (pet.headPatRemaining && dt) {
      if (gesture) gesture.until += dt
      if (play) { play.walkStart += dt; if (play.usingAt !== undefined) play.usingAt += dt }
      if (food?.eatingAt !== undefined) food.eatingAt += dt
      publishRoomToys(pet, rooms[pet.scene])
      return
    }
    if (leavingTable) {
      const dy = Math.min(dt * .056, 139 - (pet.rabbitY ?? 139))
      pet.rabbitY = (pet.rabbitY ?? 139) + dy
      pet.x += dy
      pet.facing = 1
      leavingTable = pet.rabbitY < 139
      if (leavingTable) return
    }
    const hungry = stats.satiety < 90
    let room = rooms[pet.scene]
    const ballRequested = Boolean(room.awaitingPlay & stressBallToy)
    if (play?.bedtime && stats.energy >= play.wakeEnergy) { play = undefined; lastInput = time }
    if (!ballRequested && play?.bedtime && hungry && play.gardenFood && !rooms[1].foods.length && rooms[0].foods.length) {
      switchRoom(0)
      room = rooms[pet.scene]
    }
    const first = room.foods[0]
    const veryHungry = stats.satiety <= 25
    if ((gesture?.action !== 15 || veryHungry) && first && time - first.droppedAt >= fallMs && hungry) {
      if (play?.bedtime || veryHungry || play?.autonomous) play = undefined
      if (!play && !food) food = { target: first.x - (first.x >= pet.x ? 28 : -28) }
    }
    pet.actionAgeMs = undefined
    if (gesture?.action === 15) {
      const age = time + binkyDuration - gesture.until, motion = binkyMotion(age)
      pet.x = danceOrigin + danceDirection * motion.travel
      pet.facing = danceDirection * motion.facing
      pet.actionAgeMs = age
    } else if (gesture?.action === 13) pet.actionAgeMs = time + 3875 - gesture.until
    else if (gesture?.action === 6 && !food) {
      const facing = pet.facing ?? 1
      pet.x = petRunPosition(pet.x, facing, dt)
      pet.actionAgeMs = time + petRunDurationMs - gesture.until
      if (pet.x === petRunBoundary(facing)) gesture = undefined
    }
    if (gesture && (food || time >= gesture.until)) {
      if (!food && gesture.action === 11) reward(0, -1, -4, 0)
      gesture = undefined
    }
    if (gesture?.action !== 15 && !food && !(hungry && first)) {
      if (ballRequested && dropProgress(room, stressBallToy) === 100 && !play?.ball && play?.item !== petCarrotToy) {
        startRoomToy(room, stressBallToy)
        gesture = undefined
      } else if (!play && (room.awaitingPlay & petCarrotToy) && dropProgress(room, petCarrotToy) === 100 &&
          stats.mood < 90 && stats.energy > 15) {
        startRoomToy(room, petCarrotToy)
        gesture = undefined
      }
    }
    if (!play && !food && !gesture && (!first || !hungry) && stats.energy <= petAutoSleepEnergy && time - lastInput >= petAutoSleepIdleMs) {
      visitHutch(true, true)
      room = rooms[pet.scene]
    }
    if (!play && !food && !gesture && room.placed && (!first || !hungry) && !veryHungry &&
        stats.energy > petAutoSleepEnergy && time - lastOwnerInput >= petAutoToyOwnerQuietMs && time >= nextAutoPlayAt) {
      const carrotReady = (room.placed & petCarrotToy) && dropProgress(room, petCarrotToy) === 100
      const ballReady = (room.placed & stressBallToy) && dropProgress(room, stressBallToy) === 100
      if (carrotReady && (room.lastToy === stressBallToy || !ballReady)) startRoomToy(room, petCarrotToy, true)
      else if (ballReady) startRoomToy(room, stressBallToy, true)
    }
    if (!play && !food && !gesture && time >= nextLook && time - lastInput >= 6000) {
      nextLook = time + 12000
      looks++
      if (looks % 2 === 1) gesture = { action: 8, until: time + petDaydreamMs }
      else if (stats.energy > 15 && Math.random() * 100 < binkyChance(stats.mood)) startBinky()
      else {
        if (looks % 5 === 2) gesture = { action: 16, until: time + 2500 }
        else if (looks % 5 === 0) gesture = { action: 17, until: time + 3000 }
        else if (looks % 4 === 0 && pet.scene === 1) startActivity(3)
        else gesture = { action: 13, until: time + 3875 }
      }
    }
    if (play) {
      const hutch = play.item === 1
      if (play.usingAt === undefined) {
        if (hutch || play.item === 3) {
          const target = hutch ? pet.hutchPosition ?? defaultHutchPosition : pet.tablePosition ?? petFurniture[1].position
          const dx = target.x - play.fromX, dy = target.y - play.fromY
          const distance = Math.max(Math.abs(dx), Math.abs(dy))
          const progress = distance ? Math.min(1, (time - play.walkStart) * .078 / distance) : 1
          pet.x = play.fromX + Math.trunc(dx * progress)
          pet.rabbitY = play.fromY + Math.trunc(dy * progress)
          if (progress === 1) { pet.x = target.x; pet.rabbitY = target.y; play.usingAt = time }
        } else if (play.ball) {
          const target = play.ball.origin - play.ball.facing * stressBall.contact
          pet.facing = target < pet.x ? -1 : 1
          if (move(target, dt * .078)) { play.usingAt = time; pet.facing = play.ball.facing }
        } else if (move(petCarrotX - 23, dt * .078)) play.usingAt = time
      } else if (!play.bedtime && time - play.usingAt >= (hutch ? 4500 : play.item === 3 ? 3400 :
          play.ball ? stressBall.push + stressBall.reach + stressBall.hug + stressBall.release : 2400)) {
        leavingTable = play.item === 3
        if (hutch) reward(0, 12, 0, 0)
        else if (play.item === 2 || play.ball) {
          reward(-1, -petToyEnergyCost, 6, play.autonomous ? 0 : 1)
          deferAutoPlay()
        }
        lastInput = time
        play = undefined
      } else if (play.ball) {
        const age = time - play.usingAt
        const motion = stressBallMotion(play.ball.origin, play.ball.facing, age)
        room.ballX = motion.ballX
        pet.x = motion.x
        pet.rabbitY = motion.y
        pet.facing = play.ball.facing
        pet.actionAgeMs = age
      }
    } else if (food) {
      if (food.eatingAt === undefined) {
        if (move(food.target, dt * .088)) food.eatingAt = time
      } else if (time - food.eatingAt >= 850) {
        room.foods.shift()
        food = undefined
        reward(12, 0, 3, 1)
        onSnackEaten?.()
        lastInput = time
      }
    }
    const foods = room.foods.map((item, index) => {
      const t = Math.min(1, (time - item.droppedAt) / fallMs)
      return { id: item.id, x: item.x, y: Math.floor(-9 + 69 * t * (1 + t)),
        stage: index === 0 && food?.eatingAt !== undefined ? 2 : t === 1 ? 1 : 0 }
    })
    const toyPhase = !play ? 0 : play.usingAt === undefined ? 1 : 2
    pet.action = play ? toyPhase === 1 || play.ball ? 1 : play.item === 1 ? 2 : play.item === 3 ? 14 : 3 :
      food ? food.eatingAt === undefined ? 5 : 3 : leavingTable ? 1 : gesture?.action ?? 0
    pet.activeToy = play?.item ?? 0
    if (pet.activeToy === 3 && toyPhase === 2) pet.facing = -1
    if (!leavingTable && pet.activeToy !== 1 && pet.activeToy !== 3 && !play?.ball) pet.rabbitY = 139
    pet.toyPhase = toyPhase
    pet.fruit = food ? foods[0].id : 0
    pet.queue = foods.length - Number(!!food)
    publishRoomToys(pet, room)
    if (foods.length || pet.foods?.length || !pet.foods) pet.foods = foods
    setBedtime(!!play?.bedtime)
  }

  function start() {
    if (timer !== undefined) return
    lastTick = Date.now()
    lastOwnerInput = lastInput = time
    timer = window.setInterval(update, 60)
    update()
  }
  function pause() {
    if (timer === undefined) return
    window.clearInterval(timer)
    timer = undefined
    patUntil = 0
    state().headPatRemaining = 0
  }
  function changeScene(scene: number) {
    start()
    switchRoom(scene)
    lastOwnerInput = lastInput = time
    update()
  }

  function use(command: number, value: number) {
    start()
    update()
    const pet = state()
    const hungry = pet.stats!.satiety < 90
    const room = rooms[pet.scene]
    const stat = petStats.find(entry => entry.command === command)
    if (stat) {
      if (!isStatValue(value)) return '请输入 0 至 100 的整数。'
      const before = bondDeclining(pet.stats!)
      pet.stats![stat.id] = value
      if (before !== bondDeclining(pet.stats!)) bondMs = 0
    } else if (command === petLampCommand) {
      if (value !== 0 && value !== 1) return '无法识别挂灯设置。'
      pet.pendantLamp = value === 1
      pet.pendantLampLit = pet.pendantLamp && petLampIsLit(pet.hour)
      update()
      return ''
    } else if (command === petToggleLampCommand) {
      if (value !== 0 || !pet.pendantLamp) return '先在装修里安装挂灯。'
      pet.pendantLampLit = !(pet.pendantLampLit ?? petLampIsLit(pet.hour))
      lastOwnerInput = time
      update()
      return ''
    } else if (command === 22) {
      if (value < 0 || value > 23 || value === 7 || !Number.isInteger(value)) return '无法识别摸头手势。'
      if (value === 5 || value === 6) {
        if (time < patUntil && pet.headPatKind) patUntil = time + (value === 5 ? 200 : 1200)
        update()
        return ''
      }
      const newGesture = value < 3
      if (newGesture || (pet.headPatKind && time < patUntil && time - lastPatReward >= petRubRewardMs)) {
        reward(0, 0, 0, 1)
        lastPatReward = time
      }
      if (newGesture || time >= patUntil) rubIndex = rubCenter
      patUntil = time + 1200
      pet.headPatKind = value >= 8 ? (value < 16 ? 1 : 2) : value > 2 ? value - 2 : value
      if (pet.headPatKind) {
        rubIndex = value >= 8 ? value % 8 : moveRubIndex(rubIndex, pet.headPatKind === 1 ? 1 : -1)
      }
      pet.headPatPhase = 2 + rubIndex
    } else if (command === 2) {
      if (room.foods.length >= 8) return '场内已有八份零食。'
      const preferred = pet.x + (value % 2 ? 77 : -77)
      const lanes = Array.from({ length: 8 }, (_, i) => 41 + i * 34)
      const free = lanes.filter(x => room.foods.every(item => item.x !== x))
      const x = free.reduce((a, b) => Math.abs(a - preferred) <= Math.abs(b - preferred) ? a : b)
      room.foods.push({ id: value, x, droppedAt: time })
      if (play?.bedtime && hungry) play = undefined
    } else if (command === 7) {
      if (value !== petCarrotToy && value !== stressBallToy) return '此场景不支持该玩具。'
      place(room, value)
    } else if (command === 11) {
      if ((value !== petCarrotToy && value !== stressBallToy) || !(room.placed & value)) return '请先投放玩具。'
      if (value === stressBallToy) {
        if (!play?.ball) room.awaitingPlay |= stressBallToy
      } else {
        if (dropProgress(room, value) < 100 || !!play || (hungry && room.foods.length)) return '兔子正在忙，请稍后再试。'
        startRoomToy(room, value)
      }
    } else if (command === 14) {
      const position = { x: value & 511, y: value >> 9 }
      if (!isHutchPosition(position.x, position.y)) return '请将兔窝放在场景范围内。'
      pet.hutchPosition = position
      if (play?.item === 1) {
        if (play.usingAt === undefined) {
          play.fromX = pet.x
          play.fromY = pet.rabbitY ?? 139
          play.walkStart = time
        } else { pet.x = position.x; pet.rabbitY = position.y }
      }
    } else if (command === 15) {
      if (food) return '兔子正在吃零食。'
      if (play?.item !== 1) visitHutch(false)
    } else if (command === 3) {
      if (food || (value !== 2 && play && !play.bedtime)) return '兔子正在忙，请稍后再试。'
      if (value === 15) {
        play = undefined
        startBinky()
      } else if (value === 14) {
        if (pet.scene !== 1 || play) return '请在宝宝房空闲时查看玩具桌。'
        startActivity(3)
      } else if (value === 2) {
        if (!play?.bedtime) visitHutch(true)
      } else if (value === 6) {
        play = undefined
        pet.facing = petRunFacing(pet.x, pet.facing ?? 1)
        gesture = { action: 6, until: time + petRunDurationMs }
      } else {
        play = undefined
        gesture = value === 0 ? undefined : { action: value, until: time + (value === 8 ? petDaydreamMs : value === 12 ? petGazeOwnerMs : value === 17 ? 3000 : value === 16 ? 2500 : value === 13 ? 3875 : value === 7 ? 500 : value === 9 ? 2300 : 2050) }
      }
    }
    lastOwnerInput = lastInput = time
    update()
    return ''
  }
  function reset() {
    pause()
    play = undefined
    food = undefined
    gesture = undefined
    metabolism = energyMs = exerciseMs = bondMs = unattendedMs = lastOwnerInput = time = 0
    wasSleeping = false
    nextLook = 6000
    nextAutoPlayAt = petAutoToyMinMs
    looks = 0
    leavingTable = false
    for (let i = 0; i < rooms.length; i++) rooms[i] = emptyRoom()
  }
  return { use, start, pause, changeScene, reset }
}
