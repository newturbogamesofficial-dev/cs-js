import fs from 'fs';

// Простое хранилище в JSON-файле. Для продакшена замените на PostgreSQL/MongoDB.
export class Store {
  constructor(file) {
    this.file = file;
    this.data = fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : { users: {}, listings: [], nextId: 10000001 };
    this.timer = null;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      fs.writeFile(this.file, JSON.stringify(this.data, null, 2), () => {});
    }, 300);
  }
}
