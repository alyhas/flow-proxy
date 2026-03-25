function mergeConfigIntoOptions(baseOptions, configData, fieldRules) {
  const merged = { ...configData, ...baseOptions };

  for (const rule of fieldRules) {
    if (rule.when(baseOptions) && configData[rule.configKey] !== undefined) {
      merged[rule.optionKey] = configData[rule.configKey];
    }
  }

  return merged;
}

export function mergeStartRunOptionsWithConfig({
  options,
  configData,
  defaultBatchSize,
}) {
  const merged = mergeConfigIntoOptions(options, configData, [
    { optionKey: 'parallel', configKey: 'parallel', when: (current) => current.parallel === '1' },
    { optionKey: 'count', configKey: 'count', when: (current) => current.count === String(defaultBatchSize) },
    { optionKey: 'autoDownload', configKey: 'autoDownload', when: (current) => current.autoDownload === true },
    { optionKey: 'autoUpscale', configKey: 'autoUpscale', when: (current) => current.autoUpscale === true },
    { optionKey: 'autoDelete', configKey: 'autoDelete', when: (current) => current.autoDelete === false },
    { optionKey: 'autoExtend', configKey: 'autoExtend', when: (current) => current.autoExtend === false },
    { optionKey: 'extendFromTime', configKey: 'extendFromTime', when: (current) => current.extendFromTime === undefined },
  ]);

  if (options.downloadAndDeleteRemaining !== true && configData.downloadAndDeleteRemainingVideos !== undefined) {
    merged.downloadAndDeleteRemaining = configData.downloadAndDeleteRemainingVideos;
  }

  if (configData.downloadAndDeleteRemainingVideos !== undefined) {
    delete merged.downloadAndDeleteRemainingVideos;
  }

  return merged;
}

export function mergeMaxExtendOptionsWithConfig({
  options,
  configData,
}) {
  return mergeConfigIntoOptions(options, configData, [
    { optionKey: 'parallel', configKey: 'parallel', when: (current) => current.parallel === '1' },
    { optionKey: 'count', configKey: 'count', when: (current) => current.count === '1' },
    { optionKey: 'autoDownload', configKey: 'autoDownload', when: (current) => current.autoDownload === true },
    { optionKey: 'autoUpscale', configKey: 'autoUpscale', when: (current) => current.autoUpscale === true },
    { optionKey: 'autoDelete', configKey: 'autoDelete', when: (current) => current.autoDelete === false },
    { optionKey: 'extendFromTime', configKey: 'extendFromTime', when: (current) => current.extendFromTime === undefined },
  ]);
}

export default {
  mergeStartRunOptionsWithConfig,
  mergeMaxExtendOptionsWithConfig,
};
