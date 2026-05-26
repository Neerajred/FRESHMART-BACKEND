const { Pool } = require('pg');
const crypto = require('crypto');

const pool = new Pool(
  process.env.DATABASE_URL
    ? { 
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: false }
      }
    : {
      user: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || 'postgres',
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '5432', 10),
      database: process.env.DB_NAME || 'market_app',
      ssl: {
        rejectUnauthorized: false
      }
    }
);

// Mongoose-like readyState connection state
let isConnected = false;
function mongooseConnectionState() {
  return isConnected ? 1 : 0;
}

// Create database tables if they do not exist
async function createTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      mobile VARCHAR(20),
      profile_img TEXT,
      fullname VARCHAR(100),
      password VARCHAR(255),
      auth_provider VARCHAR(50) NOT NULL,
      devices JSONB DEFAULT '[]'::jsonb,
      token_version INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS addresses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(100) NOT NULL,
      mobile VARCHAR(20) NOT NULL,
      address_line1 VARCHAR(200) NOT NULL,
      address_line2 VARCHAR(200),
      city VARCHAR(100) NOT NULL,
      state VARCHAR(100) NOT NULL,
      postal_code VARCHAR(20) NOT NULL,
      country VARCHAR(100) NOT NULL,
      is_default BOOLEAN DEFAULT false,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      price NUMERIC NOT NULL,
      description TEXT,
      image TEXT,
      category VARCHAR(100),
      stock INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS carts (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      items JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS wishlists (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      items JSONB DEFAULT '[]'::jsonb,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      shipping_address_id TEXT NOT NULL REFERENCES addresses(id),
      payment_method VARCHAR(100) NOT NULL,
      payment_status VARCHAR(50) DEFAULT 'pending',
      status VARCHAR(50) DEFAULT 'processing',
      total_price NUMERIC NOT NULL,
      tax_price NUMERIC DEFAULT 0,
      shipping_price NUMERIC DEFAULT 0,
      delivered_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      items JSONB DEFAULT '[]'::jsonb
    );
  `);
}

// Database Connect with retry
async function dbConnect() {
  const maxRetries = 5;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const client = await pool.connect();
      console.log('Successfully connected to PostgreSQL');
      isConnected = true;
      client.release();
      await createTables();
      break;
    } catch (err) {
      console.error(`PostgreSQL connection error (attempt ${i + 1}/${maxRetries}):`, err.message);
      if (i === maxRetries - 1) {
        console.error('Max connection retries reached. Exiting...');
        throw err;
      }
      console.log('Retrying connection in 5 seconds...');
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

// Close connection pool
async function closeDb() {
  console.log('Closing PostgreSQL connection pool...');
  await pool.end();
  isConnected = false;
  console.log('PostgreSQL connection pool closed');
}

// Property field maps
const USER_FIELDS = {
  id: 'id',
  name: 'name',
  email: 'email',
  mobile: 'mobile',
  profileImg: 'profile_img',
  fullname: 'fullname',
  password: 'password',
  authProvider: 'auth_provider',
  devices: 'devices',
  tokenVersion: 'token_version',
  createdAt: 'created_at',
  updatedAt: 'updated_at'
};

const ADDRESS_FIELDS = {
  id: 'id',
  userId: 'user_id',
  name: 'name',
  mobile: 'mobile',
  addressLine1: 'address_line1',
  addressLine2: 'address_line2',
  city: 'city',
  state: 'state',
  postalCode: 'postal_code',
  country: 'country',
  isDefault: 'is_default',
  createdAt: 'created_at',
  updatedAt: 'updated_at'
};

const PRODUCT_FIELDS = {
  id: 'id',
  name: 'name',
  price: 'price',
  description: 'description',
  image: 'image',
  category: 'category',
  stock: 'stock'
};

const CART_FIELDS = {
  id: 'id',
  user: 'user_id',
  items: 'items',
  createdAt: 'created_at',
  updatedAt: 'updated_at'
};

const WISHLIST_FIELDS = {
  id: 'id',
  user: 'user_id',
  items: 'items',
  updatedAt: 'updated_at'
};

const ORDER_FIELDS = {
  id: 'id',
  user: 'user_id',
  shippingAddress: 'shipping_address_id',
  paymentMethod: 'payment_method',
  paymentStatus: 'payment_status',
  status: 'status',
  totalPrice: 'total_price',
  taxPrice: 'tax_price',
  shippingPrice: 'shipping_price',
  deliveredAt: 'delivered_at',
  createdAt: 'created_at',
  items: 'items'
};

// Map row to model instance
function mapRowToInstance(modelClass, fields, row) {
  if (!row) return null;
  const data = {};
  for (const [jsKey, dbKey] of Object.entries(fields)) {
    let val = row[dbKey];
    if (val !== null && (jsKey === 'price' || jsKey === 'totalPrice' || jsKey === 'taxPrice' || jsKey === 'shippingPrice')) {
      val = parseFloat(val);
    }
    data[jsKey] = val;
  }
  return new modelClass(data);
}

// Generate insert query dynamically
function getDbInsertQuery(tableName, fields, instance) {
  const dbKeys = Object.values(fields);
  const jsKeys = Object.keys(fields);
  const values = [];

  for (const jsKey of jsKeys) {
    let val = instance[jsKey];
    if (val === undefined && jsKey === 'id') {
      val = instance._id;
    }
    if (val === undefined && (jsKey === 'createdAt' || jsKey === 'updatedAt')) {
      val = new Date();
    }
    if (val === undefined) {
      val = null;
    }
    
    // Explicitly stringify objects/arrays to JSON string for JSONB columns
    if (val !== null && typeof val === 'object' && !(val instanceof Date)) {
      val = JSON.stringify(val);
    }
    
    values.push(val);
  }

  const placeholders = dbKeys.map((_, idx) => `$${idx + 1}`).join(', ');
  const columns = dbKeys.map(k => `"${k}"`).join(', ');

  const updateClauses = dbKeys
    .filter(k => k !== 'id')
    .map(k => `"${k}" = EXCLUDED."${k}"`)
    .join(', ');

  const query = `
    INSERT INTO ${tableName} (${columns})
    VALUES (${placeholders})
    ON CONFLICT (id) DO UPDATE SET ${updateClauses}
    RETURNING *;
  `;

  return { query, values };
}

// Build standard SELECT query
function buildFindQuery(queryObj, isSingle) {
  return (mongooseQuery) => {
    const tableName = mongooseQuery.tableName;
    const fields = mongooseQuery.fields;
    let sql = `SELECT * FROM ${tableName}`;
    const values = [];
    const clauses = [];
    let paramIdx = 1;

    for (const [jsKey, val] of Object.entries(queryObj)) {
      const dbKey = fields[jsKey === '_id' ? 'id' : jsKey];
      if (!dbKey) continue;

      if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
        if (val.$ne !== undefined) {
          clauses.push(`"${dbKey}" <> $${paramIdx++}`);
          values.push(val.$ne);
        } else if (val.$in !== undefined && Array.isArray(val.$in)) {
          const inPlaceholders = val.$in.map(() => `$${paramIdx++}`).join(', ');
          clauses.push(`"${dbKey}" IN (${inPlaceholders})`);
          values.push(...val.$in);
        }
      } else {
        clauses.push(`"${dbKey}" = $${paramIdx++}`);
        values.push(val);
      }
    }

    if (clauses.length > 0) {
      sql += ` WHERE ${clauses.join(' AND ')}`;
    }

    if (mongooseQuery._sort) {
      let sortClause = '';
      if (typeof mongooseQuery._sort === 'object') {
        sortClause = Object.entries(mongooseQuery._sort)
          .map(([jsKey, dir]) => {
            const dbKey = fields[jsKey] || jsKey;
            const dirStr = dir === -1 || dir === 'desc' ? 'DESC' : 'ASC';
            return `"${dbKey}" ${dirStr}`;
          })
          .join(', ');
      } else if (typeof mongooseQuery._sort === 'string') {
        const desc = mongooseQuery._sort.startsWith('-');
        const jsKey = desc ? mongooseQuery._sort.substring(1) : mongooseQuery._sort;
        const dbKey = fields[jsKey] || jsKey;
        sortClause = `"${dbKey}" ${desc ? 'DESC' : 'ASC'}`;
      }
      if (sortClause) {
        sql += ` ORDER BY ${sortClause}`;
      }
    }

    if (isSingle) {
      sql += ` LIMIT 1`;
    }

    return { query: sql, values, isSingle };
  };
}

// Deep property setter helper
function setDeepProperty(obj, path, value) {
  const parts = path.split('.');
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!current[part]) current[part] = {};
    current = current[part];
  }
  current[parts[parts.length - 1]] = value;
}

// Apply Mongoose-like updates in memory
function applyMongoUpdate(doc, update, queryObj = {}) {
  if (update.$set) {
    for (const [key, val] of Object.entries(update.$set)) {
      if (key.includes('.$.')) {
        const [arrayName, _, fieldName] = key.split('.$.');
        if (Array.isArray(doc[arrayName])) {
          const deviceId = queryObj['devices.deviceId'] || (doc.devices && doc.devices[0] && doc.devices[0].deviceId);
          const matchedItem = doc[arrayName].find(item => item.deviceId === deviceId);
          if (matchedItem) {
            matchedItem[fieldName] = val;
          }
        }
      } else if (key.includes('.$[].')) {
        const [arrayName, fieldName] = key.split('.$[].');
        if (Array.isArray(doc[arrayName])) {
          doc[arrayName].forEach(item => {
            item[fieldName] = val;
          });
        }
      } else {
        setDeepProperty(doc, key, val);
      }
    }
  }

  if (update.$inc) {
    for (const [key, val] of Object.entries(update.$inc)) {
      doc[key] = (doc[key] || 0) + val;
    }
  }

  if (update.$push) {
    for (const [key, val] of Object.entries(update.$push)) {
      if (!doc[key]) doc[key] = [];
      doc[key].push(val);
    }
  }

  if (update.$pull) {
    for (const [key, val] of Object.entries(update.$pull)) {
      if (Array.isArray(doc[key])) {
        doc[key] = doc[key].filter(item => {
          if (typeof val === 'object' && val !== null) {
            return !Object.entries(val).every(([k, v]) => item[k] === v);
          }
          return item.toString() !== val.toString();
        });
      }
    }
  }
}

// Chainable Mongoose Query Builder
class MongooseQuery {
  constructor(modelClass, tableName, fields, buildQueryFn) {
    this.modelClass = modelClass;
    this.tableName = tableName;
    this.fields = fields;
    this.buildQueryFn = buildQueryFn;
    this._populates = [];
    this._selects = [];
    this._sort = null;
  }

  populate(path) {
    this._populates.push(path);
    return this;
  }

  select(fields) {
    this._selects.push(fields);
    return this;
  }

  sort(criteria) {
    this._sort = criteria;
    return this;
  }

  async then(onResolve, onReject) {
    try {
      const result = await this.execute();
      return onResolve(result);
    } catch (err) {
      if (onReject) return onReject(err);
      throw err;
    }
  }

  async catch(onReject) {
    try {
      return await this.then(x => x);
    } catch (err) {
      return onReject(err);
    }
  }

  async execute() {
    const queryInfo = this.buildQueryFn(this);
    let result;

    if (queryInfo.customExecute) {
      result = await queryInfo.customExecute(this);
    } else {
      const { query, values, isSingle } = queryInfo;
      const res = await pool.query(query, values);
      if (isSingle) {
        result = res.rows.length > 0 ? mapRowToInstance(this.modelClass, this.fields, res.rows[0]) : null;
      } else {
        result = res.rows.map(row => mapRowToInstance(this.modelClass, this.fields, row));
      }
    }

    if (result) {
      if (Array.isArray(result)) {
        for (const item of result) {
          await this._applyPopulate(item);
          this._applySelect(item);
        }
      } else {
        await this._applyPopulate(result);
        this._applySelect(result);
      }
    }
    return result;
  }

  async _applyPopulate(instance) {
    for (const path of this._populates) {
      if (path === 'addresses' && this.tableName === 'users') {
        const res = await pool.query('SELECT * FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, updated_at DESC', [instance.id]);
        instance.addresses = res.rows.map(row => mapRowToInstance(Address, ADDRESS_FIELDS, row));
      }
      if (path === 'items.product' && (this.tableName === 'carts' || this.tableName === 'orders')) {
        if (Array.isArray(instance.items)) {
          const productIds = instance.items.map(item => item.product).filter(Boolean);
          if (productIds.length > 0) {
            const placeholders = productIds.map((_, idx) => `$${idx + 1}`).join(', ');
            const res = await pool.query(`SELECT * FROM products WHERE id IN (${placeholders})`, productIds);
            const products = res.rows.map(row => mapRowToInstance(Product, PRODUCT_FIELDS, row));
            const productMap = new Map(products.map(p => [p.id, p]));
            for (const item of instance.items) {
              item.product = productMap.get(item.product) || item.product;
            }
          }
        }
      }
      if (path === 'shippingAddress' && this.tableName === 'orders') {
        const res = await pool.query('SELECT * FROM addresses WHERE id = $1', [instance.shippingAddress]);
        if (res.rows.length > 0) {
          instance.shippingAddress = mapRowToInstance(Address, ADDRESS_FIELDS, res.rows[0]);
        }
      }
    }
  }

  _applySelect(instance) {
    if (this._selects.length === 0) return;
    const selectStr = this._selects.join(' ');
    const fields = selectStr.split(/\s+/).filter(Boolean);
    const exclude = fields.every(f => f.startsWith('-'));

    if (exclude) {
      const keysToExclude = fields.map(f => f.substring(1));
      for (const key of keysToExclude) {
        delete instance[key];
      }
    } else {
      const keysToKeep = new Set(fields);
      keysToKeep.add('id');
      keysToKeep.add('_id');
      keysToKeep.add('toObject');
      keysToKeep.add('save');
      for (const key of Object.keys(instance)) {
        if (!keysToKeep.has(key) && typeof instance[key] !== 'function') {
          delete instance[key];
        }
      }
    }
  }
}

// Base Model Class
class BaseModel {
  constructor(data = {}) {
    Object.assign(this, data);
    const anyId = data.id || data._id;
    if (anyId) {
      this.id = anyId.toString();
      this._id = anyId.toString();
    }
  }

  toObject() {
    const obj = { ...this };
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === 'function') delete obj[key];
    }
    return obj;
  }

  async save() {
    const modelClass = this.constructor;

    if (modelClass.tableName === 'carts' && this.user) {
      const existing = await pool.query('SELECT id FROM carts WHERE user_id = $1', [this.user]);
      if (existing.rows.length > 0) {
        this.id = existing.rows[0].id;
        this._id = this.id;
      }
      if (Array.isArray(this.items)) {
        for (const item of this.items) {
          if (!item._id) item._id = crypto.randomUUID();
        }
      }
    }

    if (modelClass.tableName === 'wishlists' && this.user) {
      const existing = await pool.query('SELECT id FROM wishlists WHERE user_id = $1', [this.user]);
      if (existing.rows.length > 0) {
        this.id = existing.rows[0].id;
        this._id = this.id;
      }
    }

    if (!this.id && !this._id) {
      const newId = crypto.randomUUID();
      this.id = newId;
      this._id = newId;
    }

    if (modelClass.fields.updatedAt) {
      this.updatedAt = new Date();
    }
    if (modelClass.fields.createdAt && !this.createdAt) {
      this.createdAt = new Date();
    }

    const { query, values } = getDbInsertQuery(modelClass.tableName, modelClass.fields, this);
    const res = await pool.query(query, values);
    Object.assign(this, mapRowToInstance(modelClass, modelClass.fields, res.rows[0]));
    return this;
  }

  static findById(id) {
    return new MongooseQuery(this, this.tableName, this.fields, buildFindQuery({ _id: id }, true));
  }

  static findOne(queryObj) {
    return new MongooseQuery(this, this.tableName, this.fields, buildFindQuery(queryObj, true));
  }

  static find(queryObj = {}) {
    return new MongooseQuery(this, this.tableName, this.fields, buildFindQuery(queryObj, false));
  }

  static findByIdAndUpdate(id, update, options = {}) {
    return new MongooseQuery(this, this.tableName, this.fields, () => {
      return {
        customExecute: async (queryInstance) => {
          const doc = await this.findById(id);
          if (!doc) return null;
          applyMongoUpdate(doc, update, { 'devices.deviceId': id });
          await doc.save();
          return doc;
        }
      };
    });
  }

  static findByIdAndDelete(id) {
    return new MongooseQuery(this, this.tableName, this.fields, () => {
      return {
        customExecute: async () => {
          const doc = await this.findById(id);
          if (!doc) return null;
          await pool.query(`DELETE FROM ${this.tableName} WHERE id = $1`, [id]);
          return doc;
        }
      };
    });
  }

  static findOneAndDelete(queryObj) {
    return new MongooseQuery(this, this.tableName, this.fields, () => {
      return {
        customExecute: async () => {
          const doc = await this.findOne(queryObj);
          if (!doc) return null;
          await pool.query(`DELETE FROM ${this.tableName} WHERE id = $1`, [doc.id]);
          return doc;
        }
      };
    });
  }

  static async updateOne(queryObj, update) {
    const doc = await this.findOne(queryObj);
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyMongoUpdate(doc, update, queryObj);
    await doc.save();
    return { matchedCount: 1, modifiedCount: 1, acknowledged: true };
  }

  static async updateMany(queryObj, update) {
    const docs = await this.find(queryObj);
    for (const doc of docs) {
      applyMongoUpdate(doc, update, queryObj);
      await doc.save();
    }
    return { matchedCount: docs.length, modifiedCount: docs.length, acknowledged: true };
  }
}

// Subclasses for all models
class User extends BaseModel {
  static tableName = 'users';
  static fields = USER_FIELDS;
}

class Address extends BaseModel {
  static tableName = 'addresses';
  static fields = ADDRESS_FIELDS;
}

class Product extends BaseModel {
  static tableName = 'products';
  static fields = PRODUCT_FIELDS;

  static async insertMany(products) {
    const result = [];
    for (const prod of products) {
      // Clean up fields to match schema if needed
      const instance = new Product({
        id: prod.id || prod._id,
        name: prod.name,
        price: prod.price,
        description: prod.description,
        image: prod.image,
        category: prod.category,
        stock: prod.stock || 0
      });
      await instance.save();
      result.push(instance);
    }
    return result;
  }
}

class Cart extends BaseModel {
  static tableName = 'carts';
  static fields = CART_FIELDS;
}

class Wishlist extends BaseModel {
  static tableName = 'wishlists';
  static fields = WISHLIST_FIELDS;
}

class Order extends BaseModel {
  static tableName = 'orders';
  static fields = ORDER_FIELDS;
}

module.exports = {
  dbConnect,
  closeDb,
  mongooseConnectionState,
  User,
  Address,
  Product,
  Cart,
  Wishlist,
  Order
};
