import { LocalStorageProxy } from "./storage";

describe("LocalStorageProxy", () => {
  let originalLocalStorage;

  let localStorageMock = {
    getItem: jest.fn(),
    setItem: jest.fn(),
    removeItem: jest.fn(),
  };

  beforeEach(() => {
    originalLocalStorage = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { value: localStorageMock, configurable: true });
  });

  afterEach(() => {
    localStorageMock.getItem.mockClear();
    localStorageMock.setItem.mockClear();
    localStorageMock.removeItem.mockClear();
    Object.defineProperty(window, "localStorage", originalLocalStorage);
  });

  it("proxies to underlying storage when consent granted", () => {
    const storage = new LocalStorageProxy({ deviceAccess: true });

    storage.getItem("key");
    expect(localStorageMock.getItem).toHaveBeenCalledWith("key");

    storage.setItem("key", "value");
    expect(localStorageMock.setItem).toHaveBeenCalledWith("key", "value");

    storage.removeItem("key");
    expect(localStorageMock.removeItem).toHaveBeenCalledWith("key");
  });

  it("doesn't read or write underlying storage when consent not granted", () => {
    const storage = new LocalStorageProxy({ deviceAccess: false });

    const result = storage.getItem("key");
    expect(localStorageMock.getItem).not.toHaveBeenCalled();
    expect(result).toBeNull();

    storage.setItem("key", "value");
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
  });

  it("removes from underlying storage even when consent not granted", () => {
    const storage = new LocalStorageProxy({ deviceAccess: false });

    storage.removeItem("key");
    expect(localStorageMock.removeItem).toHaveBeenCalledWith("key");
  });
});
