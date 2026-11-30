const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

const path = resolve(__dirname, '../electron/controller/serialPort.ts')
const code = ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

test('discovery skips Bluetooth COM ports and finds the keyboard on a later scan', async () => {
  const opened = []
  const bluetooth = { path: 'COM12', pnpId: 'BTHENUM\\{test}' }
  const keyboard = { path: 'COM15', vendorId: '07CF', productId: '4F0F' }
  let devices = [bluetooth]

  class Port extends EventEmitter {
    static list = async () => devices
    constructor({ path }) { super(); this.path = path }
    open(callback) {
      opened.push(this.path)
      assert.equal(this.path, keyboard.path)
      this.isOpen = true
      callback()
    }
    write(handshake, callback) { this.emit('data', handshake); callback() }
    drain(callback) { callback() }
  }

  const exports = {}
  runInNewContext(code, { exports, Buffer, setTimeout: fn => setTimeout(fn, 0), console: { info() {} },
    require(name) {
      if (name === 'serialport') return { SerialPort: Port }
      if (name === 'node:crypto') return require(name)
      return {}
    }
  })
  const connection = exports.default
  assert.equal(await connection.connectHardware(), false)
  assert.deepEqual(opened, [])

  devices = [bluetooth, keyboard]
  const first = connection.connectHardware()
  assert.equal(connection.connectHardware(), first)
  assert.equal(await first, true)
  assert.deepEqual(opened, ['COM15'])
})
