// META: title=IndexedDB: clone before key path evaluation
// META: global=window,worker
// META: script=resources/support.js

'use strict';

function ProbeObject() {
  this.id_count = 0;
  this.invalid_id_count = 0;
  this.prop_count = 0;
  Object.defineProperties(this, {
    id: {
      enumerable: true,
      get() {
        ++this.id_count;
        return 1000 + this.id_count;
      },
    },
    invalid_id: {
      enumerable: true,
      get() {
        ++this.invalid_id_count;
        return {};
      },
    },
    prop: {
      enumerable: true,
      get() {
        ++this.prop_count;
        return 2000 + this.prop_count;
      },
    },
  });
}

function createObjectStoreWithKeyPath(
    storeName, keyPath, autoIncrement = false) {
  return (t, db) => {
    db.createObjectStore(storeName, {keyPath, autoIncrement});
  };
}

function createObjectStoreWithIndex(
    storeName, keyPath, indexName, indexKeyPath) {
  return (t, db) => {
    const storeOptions = keyPath ? {keyPath} : {};
    const store = db.createObjectStore(storeName, storeOptions);

    // If index parameters are provided, create the index.
    if (indexName && indexKeyPath) {
      store.createIndex(indexName, indexKeyPath);
    }
  };
}

function createTransactionAndReturnObjectStore(db, storeName) {
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  return {tx, store};
}

indexeddb_test(createObjectStoreWithKeyPath('store', 'id', true), (t, db) => {
  const {store} = createTransactionAndReturnObjectStore(db, 'store');
  const obj = new ProbeObject();
  store.put(obj);
  assert_equals(
      obj.id_count, 1,
      'put() operation should access primary key property once');
  assert_equals(
      obj.prop_count, 1, 'put() operation should access other properties once');
  t.done();
}, 'Key generator and key path validity check operates on a clone');

indexeddb_test(
    createObjectStoreWithKeyPath('store', 'invalid_id', true), (t, db) => {
      const {store} = createTransactionAndReturnObjectStore(db, 'store');
      const obj = new ProbeObject();
      assert_throws_dom('DataError', () => {
        store.put(obj);
      }, 'put() should throw if primary key cannot be injected');
      assert_equals(
          obj.invalid_id_count, 1,
          'put() operation should access primary key property once');
      assert_equals(
          obj.prop_count, 1,
          'put() operation should access other properties once');
      t.done();
    }, 'Failing key path validity check operates on a clone');

indexeddb_test(
    createObjectStoreWithIndex('store', null, 'index', 'prop'), (t, db) => {
      const {store} = createTransactionAndReturnObjectStore(db, 'store');
      const obj = new ProbeObject();
      store.put(obj, 'key');
      assert_equals(
          obj.prop_count, 1, 'put() should access index key property once');
      assert_equals(
          obj.id_count, 1,
          'put() operation should access other properties once');
      t.done();
    }, 'Index key path evaluations operate on a clone');

indexeddb_test(
    createObjectStoreWithIndex('store', 'id', 'index', 'prop'), (t, db) => {
      const {store} = createTransactionAndReturnObjectStore(db, 'store');
      const obj = new ProbeObject();
      store.put(obj);
      assert_equals(
          obj.id_count, 1, 'put() should access primary key property once');
      assert_equals(
          obj.prop_count, 1, 'put() should access index key property once');
      t.done();
    }, 'Store and index key path evaluations operate on the same clone');

indexeddb_test(
    createObjectStoreWithIndex('store', 'id', 'index', 'prop'), (t, db) => {
      const {store} = createTransactionAndReturnObjectStore(db, 'store');
      store.put(new ProbeObject());

      store.openCursor().onsuccess = t.step_func((event) => {
        const cursor = event.target.result;

        const obj = new ProbeObject();
        cursor.update(obj);
        assert_equals(
            obj.id_count, 1, 'put() should access primary key property once');
        assert_equals(
            obj.prop_count, 1, 'put() should access index key property once');

        t.done();
      });
    }, 'Cursor update checks and keypath evaluations operate on a clone');

indexeddb_test(
    createObjectStoreWithIndex(
        'store', null, 'index', 'blob.expando.val'),
    (t, db) => {
      const {store} = createTransactionAndReturnObjectStore(db, 'store');

      const blob = new Blob(['data']);
      let trapFired = false;
      blob.expando = new Proxy({val: 'key'}, {
        getOwnPropertyDescriptor(target, prop) {
          trapFired = true;
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });

      const request = store.put({blob}, 'key');
      request.onsuccess = t.step_func(() => {
        assert_false(trapFired, 'Proxy trap on Blob expando must not fire');
        t.done();
      });
      request.onerror = t.unreached_func('put() should not fail');
    },
    'Blob expando properties are stripped in the clone used for index key path evaluation');

function put_and_expect_keys(
    createValue, expectedKey, expectedIndexKey, description) {
  indexeddb_test(
      createObjectStoreWithIndex('store', 'id', 'index', 'a.b'), (t, db) => {
        const {tx, store} = createTransactionAndReturnObjectStore(db, 'store');
        store.put(createValue()).onsuccess = t.step_func((event) => {
          assert_equals(event.target.result, expectedKey, 'primary key');
        });
        store.openCursor().onsuccess = t.step_func((event) => {
          assert_equals(event.target.result.value.id, expectedKey, 'stored key');
        });
        store.index('index').openKeyCursor().onsuccess = t.step_func(
            (event) => {
              assert_equals(event.target.result?.key, expectedIndexKey, 'index key');
            });
        tx.oncomplete = t.step_func_done();
      }, description);
}

put_and_expect_keys(
    () => ({id: 1, a: {b: 'x', c: [1, {d: new Date()}]}, blob: new Blob(['y'])}),
    1, 'x', 'Keys of a value without getters');

put_and_expect_keys(() => {
  const value = {
    id: 1,
    c: {
      get d() {
        value.id = 2;
        value.a.b = 'y';
      }
    },
    a: {b: 'x'}
  };
  return value;
}, 1, 'y', 'A getter changes keys during the clone');

put_and_expect_keys(
    () => ({id: 1, a: Object.defineProperty({}, 'b', {value: 'x'})}), 1,
    undefined, 'A non-enumerable property is not an index key');

put_and_expect_keys(
    () => ({id: 1, a: Object.create({b: 'x'})}), 1, undefined,
    'An inherited property is not an index key');

put_and_expect_keys(
    () => ({id: 1, a: new class { b = 'x'; }}), 1, 'x',
    'An instance of a class has an index key');

indexeddb_test(createObjectStoreWithKeyPath('store', 'id'), (t, db) => {
  const {store} = createTransactionAndReturnObjectStore(db, 'store');
  for (const [name, value] of [
           ['missing', {}],
           ['non-enumerable', Object.defineProperty({}, 'id', {value: 1})],
           ['inherited', Object.create({id: 1})], ['null', {id: null}],
           ['NaN', {id: NaN}], ['object', {id: {}}]]) {
    assert_throws_dom('DataError', () => store.put(value), name);
  }
  for (const id of [1, {}]) {
    assert_throws_dom('DataCloneError', () => store.put({id, f() {}}));
  }
  t.done();
}, 'Values without a valid primary key, or which cannot be cloned');
