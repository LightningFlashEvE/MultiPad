import { sceneDarkness } from './petScene'

type Point = { x: number; y: number }
type Blocker = Point & { halfWidth: number; floor: number }
export interface NurseryLighting {
  hour: number
  minute: number
  season: number
  lamp?: Point
  table: Point
  hutch?: Point
}

const lightStep = 4
const lightLevels = 15
const seasons = [0, 0xffdb82, 0xdd975e, 0xb6d7f1]
const shadowTop = 138
const shadowProfile = [4, 6, 8, 8, 7, 6, 4, 2]
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

function inWindow(x: number, y: number) {
  if (y < 17 || y >= 71 || (y >= 44 && y <= 46) || (x >= 137 && x <= 141)) return false
  const curtain = y < 49 ? 20 - Math.floor((y - 12) / 3) : 8 + Math.floor((y - 49) / 4)
  return x >= Math.max(96, 83 + curtain) && x < Math.min(184, 196 - curtain)
}

function makeLights({ hour, minute, lamp, table, hutch }: NurseryLighting) {
  const time = hour * 60 + minute
  const sunStrength = Math.max(0, Math.min(12, Math.trunc((time - 360) / 8), Math.trunc((1140 - time) / 8)))
  const sunTilt = Math.trunc((750 - time) / 8)
  const bulb = lamp && { x: lamp.x, y: lamp.y + 31 }
  const blockers: Blocker[] = [{ x: table.x - 53, y: table.y - 23, halfWidth: 35, floor: Math.max(116, table.y + 7) }]
  if (hutch) blockers.push({ x: hutch.x, y: hutch.y - 31, halfWidth: 25, floor: Math.max(116, hutch.y) })

  return (x: number, y: number) => {
    const depth = y - 64
    const beamCenter = 140 + Math.trunc(depth * sunTilt / 64)
    const beamWidth = 34 + Math.trunc(depth / 7)
    let window = depth > 0 ? Math.trunc(sunStrength * Math.max(0,
      Math.min(15, depth, beamWidth - Math.abs(x - beamCenter))) / 15) : 0
    let pendant = 0
    if (bulb) {
      const down = y - bulb.y
      const offAxis = Math.abs(x - bulb.x)
      const halo = Math.max(0, 8 - Math.trunc((offAxis + Math.abs(down) * 2) / 3))
      const cone = 17 + Math.trunc(down * 3 / 4)
      const beam = down < 0 ? 0 : Math.trunc(Math.max(0, lightLevels - Math.trunc(down / 23)) *
        Math.max(0, Math.min(28, cone - offAxis)) / 28)
      pendant = Math.max(halo, beam)
    }

    // Trace three rays to samples across each source. A blocker casts a soft-edged shadow on the floor.
    if (window) {
      const visible = [-7, 0, 7].filter(offset => !blockers.some(blocker => y >= blocker.floor && blocker.y > 64 &&
        Math.abs(x + offset - Math.trunc((y - blocker.y) * sunTilt / 64) - blocker.x) <= blocker.halfWidth)).length
      window = Math.trunc(window * visible / 3)
    }
    if (bulb && pendant && y >= 116) {
      const visible = [-6, 0, 6].filter(offset => {
        const sx = bulb.x + offset
        return !blockers.some(blocker => y >= blocker.floor && blocker.y > bulb.y &&
          Math.abs(sx + Math.trunc((x - sx) * (blocker.y - bulb.y) / (y - bulb.y)) - blocker.x) <= blocker.halfWidth)
      }).length
      pendant = Math.trunc(pendant * visible / 3)
    }
    return { window, pendant }
  }
}

export function nurseryLightAt(lighting: NurseryLighting, x: number, y: number) {
  return inWindow(x, y) ? { window: 0, pendant: 0 } : makeLights(lighting)(x, y)
}

function tintMix(darkness: number, season: number, window: number, pendant: number) {
  let keep = 256
  const channels = [0, 0, 0]
  function mix(color: number, weight: number) {
    keep = keep * (32 - weight) >> 5
    for (let i = 0; i < 3; i++) {
      channels[i] = (channels[i] * (32 - weight) >> 5) + (color >> (16 - 8 * i) & 255) * weight * 8
    }
  }
  if (season) mix(seasons[season], 4)
  mix(0x3f486a, Math.trunc(darkness * Math.max(0, lightLevels - window - pendant) / lightLevels))
  mix(0xffefd1, Math.trunc(window * 6 / lightLevels))
  mix(0xffcf8b, Math.trunc(pendant * 8 / lightLevels))
  const alpha = 256 - keep
  return alpha ? [...channels.map(channel => Math.round(channel / alpha)), Math.round(alpha * 255 / 256)] : [0, 0, 0, 0]
}

export function drawNurseryLighting(ctx: CanvasRenderingContext2D, lighting: NurseryLighting) {
  const { hour, minute, season } = lighting
  const darkness = 2 + Math.trunc(sceneDarkness(hour, minute) * 18 / 56)
  const lightsAt = makeLights(lighting)
  const mix = Array.from({ length: 16 * 16 }, (_, i) => tintMix(darkness, season, i >> 4, i & 15))
  const layer = ctx.createImageData(320, 172)
  const levelsByCell = new Uint8Array(80 * 43)
  for (let cy = 0; cy < 172; cy += lightStep) for (let cx = 0; cx < 320; cx += lightStep) {
    const levels = lightsAt(cx + 2, cy + 2)
    const index = (levels.window << 4) | levels.pendant
    levelsByCell[(cy >> 2) * 80 + (cx >> 2)] = index
    const local = mix[index]
    for (let y = cy; y < cy + lightStep; y++) for (let x = cx; x < cx + lightStep; x++) {
      layer.data.set(inWindow(x, y) ? mix[0] : local, (y * 320 + x) * 4)
    }
  }
  ctx.putImageData(layer, 0, 0)
  return (x: number, y: number) => levelsByCell[(y >> 2) * 80 + (x >> 2)]
}

export function projectFloorShadow(x: number, height: number, radius: number, levels: number, clock: number, lamp?: Point) {
  const pendant = lamp ? levels & 15 : 0
  const window = levels >> 4
  if (!pendant && !window) return undefined
  const sunTilt = Math.trunc((750 - clock) / 8)
  let length = Math.trunc(sunTilt * height / 64)
  let rows = clamp(5 + Math.trunc(height / 4), 7, 15)
  if (lamp && pendant) {
    // Project the caster away from the bulb onto the floor. Low lamps stretch the shadow.
    const clearance = Math.max(20, shadowTop - lamp.y - 31 - height)
    const lampLength = clamp(Math.trunc((x - lamp.x) * height / clearance), -38, 38)
    const lampRows = clamp(5 + Math.trunc(20 * height / clearance), 7, 15)
    length = Math.trunc((lampLength * pendant + length * window) / (pendant + window))
    rows = Math.trunc((lampRows * pendant + rows * window) / (pendant + window))
  }
  return { x, radius, length, rows, strength: Math.max(window, pendant) + 4 }
}

export function drawFloorShadow(ctx: CanvasRenderingContext2D, shadow: ReturnType<typeof projectFloorShadow>) {
  if (!shadow) return
  const { x, radius, length, rows, strength } = shadow
  for (let row = 0; row < rows; row++) {
    const center = x + Math.trunc(length * row / (rows - 1))
    const width = Math.trunc((radius * shadowProfile[Math.trunc(row * 8 / rows)] + 7) / 8)
    const opacity = (strength - Math.trunc(strength * row / (2 * rows))) / 32
    ctx.fillStyle = 'rgba(56, 46, 53, ' + opacity / 3 + ')'
    ctx.fillRect(center - width - 2, shadowTop + row, 2 * width + 5, 1)
    ctx.fillStyle = 'rgba(56, 46, 53, ' + opacity * 2 / 3 + ')'
    ctx.fillRect(center - width, shadowTop + row, 2 * width + 1, 1)
  }
}
