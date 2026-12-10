import fs from 'fs'
import path from 'path'

const STATS_FILE = path.join(process.cwd(), 'stats.json')

// Cola interna para evitar que dos escrituras choquen al mismo tiempo
let writePromise = Promise.resolve()

export async function getStats() {
    try {
        const data = await fs.promises.readFile(STATS_FILE, 'utf-8')
        return JSON.parse(data)
    } catch {
        // Si el archivo no existe o está corrupto, devolvemos el estado inicial
        return { total: 0, success: 0, errors: 0 }
    }
}

export function updateStats(type) {
    // Encolamos la actualización para que no haya condiciones de carrera
    writePromise = writePromise.then(async () => {
        const stats = await getStats()
        
        stats.total += 1
        if (type === 'success') stats.success += 1
        if (type === 'error') stats.errors += 1

        await fs.promises.writeFile(STATS_FILE, JSON.stringify(stats, null, 2))
    }).catch(() => {})
    
    return writePromise
}