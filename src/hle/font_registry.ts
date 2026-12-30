const latinStyles = [1, 2, 5, 6];

export const internalFonts = [
    {file: 'jpn0.pgf', name: 'FTT-NewRodin Pro DB', size: 10.125, family: 1, style: 103, language: 1, country: 1},
    ...Array.from({length: 16}, (_, index) => {
        const serif = (index & 1) !== 0;
        return {
            file: `ltn${index}.pgf`,
            name: serif ? 'FTT-Matisse Pro Latin' : 'FTT-NewRodin Pro Latin',
            size: index < 8 ? 10.125 : 7,
            family: serif ? 2 : 1,
            style: latinStyles[(index >>> 1) & 3],
            language: 2,
            country: 1,
        };
    }),
    {file: 'kr0.pgf', name: 'AsiaNHH(512Johab)', size: 10.125, family: 1, style: 1, language: 3, country: 3},
];
