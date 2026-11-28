// Общие настройки игры. Меняйте здесь звания, предметы, квесты и карту.

export const RANKS = [
  { name: 'Новичок', xp: 0 },
  { name: 'Рекрут', xp: 300 },
  { name: 'Солдат', xp: 1000 },
  { name: 'Сержант', xp: 2500 },
  { name: 'Лейтенант', xp: 5000 },
  { name: 'Капитан', xp: 9000 },
  { name: 'Майор', xp: 15000 },
  { name: 'Полковник', xp: 25000 },
  { name: 'Легенда', xp: 40000 },
];

// Пока один режим: команда против команды
export const MODES = {
  tdm: { name: '5 на 5', team: true },
};

export const ITEMS = {
  skin_gold: { name: 'Золотой AK', price: 500, color: '#e0b84a' },
  skin_blue: { name: 'Синий M4', price: 200, color: '#3b82f6' },
  skin_red: { name: 'Красный AWP', price: 900, color: '#ef4444' },
};

const tiers = (stat, label, goals, base) =>
  goals.map((goal, i) => ({
    id: `${stat}_${goal}`,
    stat,
    goal,
    name: label(goal),
    reward: base * (i + 1),
  }));

export const QUESTS = [
  ...tiers('kills', g => `Убить ${g} врагов`, [10, 50, 100, 250, 500, 1000], 50),
  ...tiers('kills_tdm', g => `Убить ${g} врагов в командном бою`, [10, 50, 150], 60),
  ...tiers('wins', g => `Выиграть ${g} раундов`, [1, 5, 20, 50], 80),
  ...tiers('matches', g => `Сыграть ${g} раундов`, [3, 10, 50, 100], 40),
];

export const ROUND_TIME = 300;     // секунд в раунде
export const TEAM_SIZE = 5;        // игроков в команде
export const LOBBY_MAX = TEAM_SIZE * 2;
export const DAMAGE = 34;          // 3 попадания = смерть
export const RESPAWN_MS = 3000;

export const SPAWNS = {
  A: [{ x: -15, y: 0, z: -15 }, { x: -15, y: 0, z: 15 }, { x: -12, y: 0, z: 0 }],
  B: [{ x: 15, y: 0, z: 15 }, { x: 15, y: 0, z: -15 }, { x: 12, y: 0, z: 0 }],
};
