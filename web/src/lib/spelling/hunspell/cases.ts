// Small dictionaries, each made up to show one part of the format, with words
// judged by Hunspell 1.7.3 itself. A case is only changed together with what
// Hunspell says about it.

export interface Case {
	name: string;
	aff: string;
	dic: string;
	right: string[];
	wrong: string[];
}

export const CASES: Case[] = [
	{
		name: 'affixes on either end, and on both',
		aff: `SET UTF-8
PFX U Y 1
PFX U 0 un .
PFX N N 1
PFX N 0 non .
SFX D Y 3
SFX D 0 d e
SFX D y ied [^aeiou]y
SFX D 0 ed [^ey]`,
		dic: `4
tie/UD
carry/D
load/UDN
play/D`,
		right: [
			'tie',
			'untie',
			'tied',
			'untied',
			'carried',
			'unloaded',
			'nonload',
			'Untied',
			'CARRIED'
		],
		wrong: ['uncarry', 'carryed', 'nonloaded', 'untieed', 'uNtie', 'played', 'un', 'ied']
	},
	{
		name: 'a suffix that takes another',
		aff: `SET UTF-8
SFX S Y 1
SFX S 0 s .
SFX R Y 1
SFX R 0 er/S .
SFX L Y 1
SFX L 0 like/S .`,
		dic: `2
bark/R
wolf/LS`,
		right: ['bark', 'barker', 'barkers', 'wolfs', 'wolflikes'],
		wrong: ['barks', 'barkerss', 'wolfer', 'wolfslike']
	},
	{
		name: 'flags of two letters, of numbers, and by alias',
		aff: `SET UTF-8
FLAG long
AF 2
AF AaBb
AF Bb
SFX Aa Y 1
SFX Aa 0 s .
SFX Bb Y 1
SFX Bb 0 ing .`,
		dic: `2
walk/1
rain/2`,
		right: ['walks', 'walking', 'raining'],
		wrong: ['rains', 'walkings']
	},
	{
		name: 'numbered flags',
		aff: `SET UTF-8
FLAG num
SFX 999 Y 1
SFX 999 0 s/1000 .
SFX 1000 Y 1
SFX 1000 0 't .`,
		dic: `1
dog/999`,
		right: ['dog', 'dogs', "dogs't"],
		wrong: ["dog't", 'dogss']
	},
	{
		name: 'case',
		aff: `SET UTF-8
KEEPCASE K
SFX S Y 1
SFX S 0 's .`,
		dic: `6
Mara/S
river
iPad/S
NATO/S
kg/K
OpenBook.org/S`,
		right: [
			'Mara',
			"MARA'S",
			'River',
			'RIVER',
			'iPad',
			'IPAD',
			"IPAD'S",
			'NATO',
			"NATO's",
			'kg',
			'OPENBOOK.ORG'
		],
		wrong: ['mara', 'rIver', 'ipad', 'Ipad', 'nato', 'Nato', 'Kg', 'KG', 'Openbook.org']
	},
	{
		name: 'stems that need an affix, and words listed as wrong',
		aff: `SET UTF-8
NEEDAFFIX X
FORBIDDENWORD F
SFX S Y 1
SFX S 0 s .
PFX P Y 1
PFX P 0 re .`,
		dic: `5
foo/XS
bar/PS
bars/F
Croy
CROY/F`,
		right: ['foos', 'bar', 'rebar', 'rebars', 'Croy'],
		wrong: ['foo', 'bars', 'Bars', 'CROY']
	},
	{
		name: 'a prefix and a suffix that only go together',
		aff: `SET UTF-8
CIRCUMFIX X
PFX A Y 2
PFX A 0 ge .
PFX A 0 ge/X .
SFX B Y 2
SFX B 0 t .
SFX B 0 en/AX .`,
		dic: `1
nomm/AB`,
		right: ['nomm', 'genomm', 'nommt', 'genommt', 'genommen'],
		wrong: ['nommen', 'gen']
	},
	{
		name: 'words made of words',
		aff: `SET UTF-8
COMPOUNDMIN 3
COMPOUNDBEGIN B
COMPOUNDMIDDLE M
COMPOUNDEND E
ONLYINCOMPOUND O
CHECKCOMPOUNDDUP
CHECKCOMPOUNDCASE
SFX S Y 1
SFX S 0 s .`,
		dic: `6
sea/BM
wall/MES
gate/E
Tor/B
mid/BO
sun`,
		right: ['seawall', 'seagate', 'seawallgate', 'seawalls', 'midgate', 'Seawall', 'Torgate'],
		wrong: ['wallsea', 'gatewall', 'mid', 'sungate', 'seasea', 'seawallsgate', 'seasun']
	},
	{
		name: 'one flag for every place in a compound, and at most so many words',
		aff: `SET UTF-8
COMPOUNDFLAG C
COMPOUNDMIN 2
COMPOUNDWORDMAX 2
CHECKCOMPOUNDTRIPLE
CHECKCOMPOUNDREP
REP 1
REP f ph`,
		dic: `6
ox/C
yoke/C
cross/C
story/C
eel/C
photon`,
		right: ['oxyoke', 'yokeox', 'crosseel'],
		wrong: ['oxyokeox', 'oxx', 'crossstory', 'yokephoton']
	},
	{
		name: 'compounds by rule',
		aff: `SET UTF-8
COMPOUNDMIN 1
ONLYINCOMPOUND c
COMPOUNDRULE 2
COMPOUNDRULE n*1t
COMPOUNDRULE n*mp`,
		dic: `14
0/nm
1/n1
2/nm
3/nm
0th/pt
1st/p
1th/tc
2nd/p
2th/tc
3rd/p
3th/tc
4th/pt
th
st`,
		right: ['1st', '11th', '21st', '22nd', '112th', '103rd', '10th', '123rd', '3', '42'],
		wrong: ['11st', '21th', '1th', '12nd', '113rd']
	},
	{
		name: 'letters read and joined another way',
		aff: `SET UTF-8
ICONV 2
ICONV ’ '
ICONV ﬁ fi
IGNORE ^
BREAK 2
BREAK -
BREAK +`,
		dic: `4
don't
first
salt
pepper`,
		right: ['don’t', 'ﬁrst', 'sa^lt', 'salt-pepper', 'salt+pepper', 'salt-pepper-first', '1,000.5'],
		wrong: ['dont', 'salt-peper', '-salt', 'salt-', 'salt/pepper']
	},
	{
		name: 'capitals on both sides of an apostrophe, and sharp s',
		aff: `SET UTF-8
CHECKSHARPS
SFX S Y 1
SFX S 0 n e`,
		dic: `4
l'amour
sant'Elia
straße/S
Fuß`,
		right: ["L'AMOUR", "SANT'ELIA", 'STRASSE', 'STRASSEN', 'FUSS', 'Straße'],
		wrong: ["Sant'elia", 'Strasse', 'Fuss', 'fuß']
	},
	{
		name: 'the Turkish i',
		aff: `SET UTF-8
LANG tr_TR`,
		dic: `3
ılık
iyi
İzmir`,
		right: ['Ilık', 'ILIK', 'İyi', 'İYİ'],
		wrong: ['Iyi', 'IYI', 'izmir', 'IZMIR']
	}
];
