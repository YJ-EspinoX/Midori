import settings from '../settings.js'

class Queue {
    constructor() {
        this.queue = []
        this.active = 0
    }

    async add(task) {
        return new Promise((resolve, reject) => {
            this.queue.push({ task, resolve, reject })
            this.processNext()
        })
    }

    async processNext() {
        if (this.active >= settings.maxConcurrent || this.queue.length === 0) return

        this.active++
        const { task, resolve, reject } = this.queue.shift()

        try {
            const result = await task()
            resolve(result)
        } catch (error) {
            reject(error)
        } finally {
            this.active--
            this.processNext() // Llamamos al siguiente en la fila
        }
    }
}

export const stickerQueue = new Queue()