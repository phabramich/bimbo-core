import PluginWorker from './worker?worker&inline';

export function createPluginWorker(): Worker {
  return new PluginWorker();
}
