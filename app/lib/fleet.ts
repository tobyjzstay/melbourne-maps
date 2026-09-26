import { RouteType } from "@/types/gtfs";
import { once } from "./once";

export type Fleet = {
  accessible?: boolean;
  airConditioned?: boolean;
  ids?: FleetId[];
  image?: string;
  label?: string;
  name?: string;
};

export type FleetId = { id: string; unit: string };

export function getFleet(
  routeType: RouteType | undefined,
  vehicleId: string,
): Fleet | null {
  switch (routeType) {
    case RouteType.Tram:
      return getTramFleet(vehicleId);
    case RouteType.Rail:
      return getRailFleet(vehicleId);
    case RouteType.UrbanRail:
      return getUrbanRailFleet(vehicleId);
    case RouteType.RegionalCoach:
      return getRegionalCoachFleet(vehicleId);
    default:
      return null;
  }
}

/**
 * @see {@link https://yarratrams.com.au/melbournes-tram-fleet|Yarra Trams}
 * @see {@link https://vicsig.net/index.php?page=trams&section=rollingstock|Vicsig }
 */
function getTramFleet(vehicleId: string): Fleet | null {
  // Tram fleet numbers are pure digits. Reject anything with letters (a metro car "858M", or a typo
  // "858X") so parseInt doesn't silently truncate it to a tram — the metro/"M"/"T" ids are only valid
  // for the rail fleets, which validate them strictly.
  if (!/^\d+$/.test(vehicleId)) return null;
  const n = parseInt(vehicleId, 10);
  if (Number.isNaN(n)) return null;

  if (n >= 116 && n <= 230) return { label: "Z3", image: "/fleet/tram/z3.png" };
  if (n >= 232 && n <= 258) return { label: "A1", image: "/fleet/tram/a.png" };
  if (n >= 259 && n <= 300) return { label: "A2", image: "/fleet/tram/a.png" };
  if (
    [856, 888, 925, 928, 946, 957, 959, 961, 981, 983, 1000, 1010].includes(n)
  )
    return { label: "W8", image: "/fleet/tram/w8.png" };
  if (n >= 2003 && n <= 2132)
    return { label: "B2", image: "/fleet/tram/b2.png", airConditioned: true };
  if (n >= 3001 && n <= 3036)
    return {
      label: "C1",
      image: "/fleet/tram/c1.png",
      accessible: true,
      airConditioned: true,
    };
  if ([5103, 5106, 5111, 5113, 5123].includes(n))
    return {
      label: "C2",
      image: "/fleet/tram/c2.png",
      accessible: true,
      airConditioned: true,
    };
  if (n >= 3501 && n <= 3538)
    return {
      label: "D1",
      image: "/fleet/tram/d1.png",
      accessible: true,
      airConditioned: true,
    };
  if (n >= 5001 && n <= 5021)
    return {
      label: "D2",
      image: "/fleet/tram/d2.png",
      accessible: true,
      airConditioned: true,
    };
  if (n >= 6001 && n <= 6050) {
    if ([6018, 6019, 6020, 6023, 6029, 6030, 6043].includes(n))
      return {
        label: "E1.5",
        name: "E1",
        image: "/fleet/tram/e.png",
        accessible: true,
        airConditioned: true,
      };
    return {
      label: "E1",
      image: "/fleet/tram/e.png",
      accessible: true,
      airConditioned: true,
    };
  }
  if (n >= 6051 && n <= 6100) {
    if ([6059, 6080].includes(n))
      return {
        label: "E1.5",
        name: "E2",
        image: "/fleet/tram/e.png",
        accessible: true,
        airConditioned: true,
      };
    return {
      label: "E2",
      image: "/fleet/tram/e.png",
      accessible: true,
      airConditioned: true,
    };
  }
  if (n >= 7001 && n <= 7100)
    return {
      label: "G1",
      image: "/fleet/tram/g1.png",
      accessible: true,
      airConditioned: true,
    };

  return null;
}

/**
 * @see {@link https://vicsig.net/passenger/rollingstock/?page=passenger&section=rollingstock|Vicsig }
 */
function getRailFleet(vehicleId: string): Fleet | null {
  const cars = vehicleId.toUpperCase().split("-").filter(Boolean);

  // Shared by the two Sprinter entries below, which differ in exactly one field.
  const sprinter: Fleet = {
    label: "S",
    name: "Sprinter",
    image: "/fleet/regional-train/sprinter.png",
    airConditioned: true,
  };

  const fleets: Array<{ fleet: Fleet; prefix: string; regex: RegExp }> = [
    {
      // The N is optional, like the S on a Sprinter and the V on a VLocity. Two reasons: the search should
      // find a loco by its bare number, and getFleetRoster enumerates the regional fleet by feeding it
      // plain digits — with the prefix required, the whole class was missing from the roster and a class
      // search for "n" returned nothing. Nothing else claims 451-475 (a bare number is not a metro car,
      // which needs its M/T suffix), so this stays unambiguous.
      regex: /^N?4(?:5[1-9]|6\d|7[0-5])$/,
      prefix: "N",
      fleet: {
        label: "N",
        image: "/fleet/regional-train/n.png",
        // NOT accessible, even though some N sets are. The wheelchair space, accessible toilet and ramp
        // all sit in the BZN carriage, and only some sets carry one — of the four in service, VN10 and
        // VN14 have a BZN, VN12 and VN17 don't. We match on the LOCOMOTIVE, which says nothing about the
        // consist behind it, so the flag cannot be earned per service. V/Line puts it as "limited
        // accessible toilets are available on locomotive-hauled services".
        //
        // Claiming it wrongly is the costly direction: someone who depends on it plans a trip that does
        // not work. Same reason Comeng and the standard Sprinter leave it off.
        airConditioned: true,
      },
    },
    {
      // 7006 alone: V/Line's accessible prototype, and the only Sprinter with an allocated wheelchair
      // space — two of them, marked on V/Line's own schematic, which draws "SPRINTER (7006 ACCESSIBLE
      // PROTOTYPE)" and "SPRINTER (STANDARD)" as different layouts. Must precede the general entry
      // below, since the first regex to match wins.
      regex: /^S?7006$/,
      prefix: "S",
      fleet: { ...sprinter, accessible: true },
    },
    {
      // Every other Sprinter: 7001-7022, less 7006. Accessible TOILETS are on all of them — that is
      // what V/Line's accessibility page means by "available on all Sprinter and VLocity trains" — but
      // a toilet is not a wheelchair space, and the standard saloon is seats end to end.
      regex: /^S?70(?:0[1-9]|1\d|2[012])$/,
      prefix: "S",
      fleet: sprinter,
    },
    {
      regex:
        /^V?(?:1[123](?:[01]\d|2[0-8]|[3-6]\d|7[0-5]|8[0-9]|9[0-2]|99)|2[123](?:[0-3]\d|4[01]))$/,
      prefix: "V",
      fleet: {
        label: "3VL",
        name: "VLocity",
        image: "/fleet/regional-train/vlocity.png",
        accessible: true,
        airConditioned: true,
      },
    },
    {
      regex: /^V?1[123]7[6-9]$/,
      prefix: "V",
      fleet: {
        label: "3VR",
        name: "VLocity",
        image: "/fleet/regional-train/vlocity.png",
        accessible: true,
        airConditioned: true,
      },
    },
    {
      regex: /^V?(?:1[12]9[3-8]|159[3-8])$/,
      prefix: "V",
      fleet: {
        label: "3VS",
        name: "VLocity",
        image: "/fleet/regional-train/vlocity.png",
        accessible: true,
        airConditioned: true,
      },
    },
  ];

  for (const car of cars) {
    for (const { regex, prefix, fleet } of fleets) {
      if (regex.test(car)) {
        const digits = car.replace(/\D/g, "");
        return { ...fleet, ids: [{ id: `${prefix}${digits}`, unit: "" }] };
      }
    }
  }

  return null;
}

const xt1Maps = once(buildXt1Maps);
const comengMaps = once(buildComengMaps);
const siemensMaps = once(buildSiemensMaps);
const xt2Maps = once(buildXt2Maps);
const hcmtMaps = once(buildHcmtMaps);

/**
 * @see {@link https://vicsig.net/suburban/fleet|Vicsig }
 */
function getUrbanRailFleet(vehicleId: string): Fleet | null {
  const cars = vehicleId.toUpperCase().split("-").filter(Boolean);

  const fleetMap: Record<string, Fleet> = {
    XT1: {
      label: "XT1",
      name: "X'Trapolis 100",
      accessible: true,
      airConditioned: true,
    },
    CE: { label: "CE", name: "Comeng", airConditioned: true },
    SM: {
      label: "SM",
      name: "Siemens",
      accessible: true,
      airConditioned: true,
    },
    XT2: {
      label: "XT2",
      name: "X'Trapolis 2",
      accessible: true,
      airConditioned: true,
    },
    HCMT: {
      label: "HCMT",
      name: "High Capacity Metro Train",
      accessible: true,
      airConditioned: true,
    },
  };

  const fleets: Array<{ fleet: Fleet; regex: RegExp }> = [
    {
      regex:
        /^(?:[1-9]|[1-9]\d|1\d{2}|2(?:[0-7]\d|8[0-8])|8(?:5[1-9]|[6-9]\d)|9(?:[0-7]\d|8[0-6]))M$|^1(?:3(?:0[1-9]|[1-9]\d)|4(?:[0-3]\d|4[0-4])|6(?:2[6-9]|[3-8]\d|9[0-3]))T$/,
      fleet: fleetMap.XT1,
    },
    {
      regex: /^[3-6]\d{2}M$|^1[01]\d{2}T$/,
      fleet: fleetMap.CE,
    },
    {
      regex: /^(?:7\d{2}|8[0-3]\d|84[0-4])M$|^2(?:5[0-6]\d|57[0-2])T$/,
      fleet: fleetMap.SM,
    },
    {
      regex: /^8[1-6](?:0[1-9]|1\d|2[0-5])M?$/,
      fleet: fleetMap.XT2,
    },
    {
      regex: /^9[01237-9]\d{2}M$/,
      fleet: fleetMap.HCMT,
    },
  ];

  let matched: Fleet | null = null;
  for (const car of cars) {
    for (const { regex, fleet } of fleets) {
      if (regex.test(car)) {
        matched = fleet;
        break;
      }
    }
    if (matched) break;
  }
  if (!matched) return null;

  type UnitMaps = {
    carMap: Map<string, string>;
    strip: (c: string) => string;
    unitMap: Map<string, string[]>;
  };
  let maps: UnitMaps | null = null;
  if (matched === fleetMap.CE) maps = { ...comengMaps(), strip: (c) => c };
  if (matched === fleetMap.SM) maps = { ...siemensMaps(), strip: (c) => c };
  if (matched === fleetMap.XT1) maps = { ...xt1Maps(), strip: (c) => c };
  if (matched === fleetMap.XT2) maps = { ...xt2Maps(), strip: (c) => c };
  if (matched === fleetMap.HCMT)
    maps = { ...hcmtMaps(), strip: (c) => c.replace(/M$/, "") };

  if (maps) {
    const { carMap, unitMap, strip } = maps;
    const seen = new Set<string>();
    const units: FleetId[] = [];
    for (const car of cars) {
      const unit = carMap.get(car);
      if (unit && !seen.has(unit)) {
        seen.add(unit);
        const id = (unitMap.get(unit) ?? []).map(strip).join("-");
        units.push({ unit, id });
      }
    }
    if (units.length > 0) return { ...matched, ids: units };
  }

  return matched;
}

/**
 * @see {@link https://vicsig.net/suburban/train/X'Trapolis|Vicsig }
 */
function buildXt1Maps() {
  const carMap = new Map<string, string>();
  const unitMap = new Map<string, string[]>();

  function addBatch(
    prefix: string,
    mOffset: number,
    tOffset: number,
    count: number,
  ) {
    for (let n = 1; n <= count; n++) {
      const unit = `${prefix}-${String(n).padStart(2, "0")}`;
      const cars = [
        `${mOffset + 2 * n - 1}M`,
        `${tOffset + n}T`,
        `${mOffset + 2 * n}M`,
      ];
      unitMap.set(unit, cars);
      for (const car of cars) carMap.set(car, unit);
    }
  }

  addBatch("IRS", 0, 1300, 38);
  addBatch("OIRS", 76, 1338, 38);
  addBatch("FIRS", 152, 1376, 14);
  addBatch("EIRS", 180, 1390, 16);
  addBatch("NIRS", 212, 1406, 10);
  addBatch("XT2016", 232, 1416, 10);
  addBatch("XT2017", 252, 1426, 18);
  addBatch("XT2018", 966, 1683, 10);

  const hillside: [string, string, string, string][] = [
    ["HILL-01", "867M", "1634T", "868M"],
    ["HILL-02", "869M", "1635T", "870M"],
    ["HILL-03", "851M", "1626T", "852M"],
    ["HILL-05", "855M", "1628T", "856M"],
    ["HILL-06", "857M", "1629T", "858M"],
    ["HILL-07", "859M", "1630T", "860M"],
    ["HILL-08", "861M", "1631T", "862M"],
    ["HILL-09", "863M", "1632T", "864M"],
    ["HILL-10", "865M", "1633T", "866M"],
    ["HILL-11", "871M", "1636T", "872M"],
    ["HILL-12", "873M", "1637T", "874M"],
    ["HILL-13", "875M", "1638T", "876M"],
    ["HILL-14", "877M", "1639T", "878M"],
    ["HILL-15", "879M", "1640T", "880M"],
    ["HILL-16", "881M", "1641T", "882M"],
    ["HILL-17", "883M", "1642T", "884M"],
    ["HILL-18", "885M", "1643T", "886M"],
    ["HILL-19", "887M", "1644T", "888M"],
    ["HILL-20", "889M", "1645T", "890M"],
    ["HILL-21", "891M", "1646T", "892M"],
    ["HILL-22", "893M", "1647T", "894M"],
    ["HILL-23", "895M", "1648T", "896M"],
    ["HILL-24", "854M", "1649T", "897M"],
    ["HILL-25", "899M", "1650T", "900M"],
    ["HILL-26", "901M", "1651T", "902M"],
    ["HILL-27", "903M", "1652T", "904M"],
    ["HILL-28", "905M", "1653T", "906M"],
    ["HILL-29", "907M", "1654T", "908M"],
    ["HILL-30", "909M", "1655T", "910M"],
    ["HILL-31", "911M", "1656T", "912M"],
    ["HILL-32", "913M", "1657T", "914M"],
    ["HILL-33", "915M", "1658T", "916M"],
    ["HILL-34", "917M", "1659T", "918M"],
    ["HILL-35", "919M", "1660T", "920M"],
    ["HILL-36", "921M", "1661T", "922M"],
    ["HILL-37", "923M", "1662T", "924M"],
    ["HILL-38", "925M", "1663T", "926M"],
    ["HILL-39", "927M", "1664T", "928M"],
    ["HILL-40", "929M", "1665T", "930M"],
    ["HILL-41", "931M", "1666T", "932M"],
    ["HILL-42", "933M", "1667T", "934M"],
    ["HILL-43", "935M", "1668T", "936M"],
    ["HILL-44", "937M", "1669T", "938M"],
    ["HILL-45", "939M", "1670T", "940M"],
    ["HILL-46", "941M", "1671T", "942M"],
    ["HILL-47", "943M", "1672T", "944M"],
    ["HILL-48", "945M", "1673T", "946M"],
    ["HILL-49", "947M", "1674T", "948M"],
    ["HILL-50", "949M", "1675T", "950M"],
    ["HILL-51", "951M", "1676T", "952M"],
    ["HILL-52", "953M", "1677T", "954M"],
    ["HILL-53", "955M", "1678T", "956M"],
    ["HILL-54", "957M", "1679T", "958M"],
    ["HILL-55", "959M", "1680T", "960M"],
    ["HILL-56", "961M", "1681T", "962M"],
    ["HILL-57", "963M", "1682T", "964M"],
    ["HILL-58", "965M", "1683T", "966M"],
  ] as [string, string, string, string][];

  for (const [unit, ...cars] of hillside) {
    unitMap.set(unit, cars);
    for (const car of cars) carMap.set(car, unit);
  }

  return { carMap, unitMap };
}

/**
 * @see {@link https://vicsig.net/suburban/train/Comeng|Vicsig }
 */
function buildComengMaps() {
  const carMap = new Map<string, string>();
  const unitMap = new Map<string, string[]>();

  // Each entry: [m1, t, m2] for standard 3-car, [m1, m2] for 2-car IEV sets.
  // Unit name is the leading M-car number (without suffix).
  const sets: string[][] = [
    ["301M", "1001T", "302M"],
    ["303M", "1002T", "304M"],
    ["307M", "1004T", "308M"],
    ["309M", "1005T", "310M"],
    ["311M", "1006T", "312M"],
    ["313M", "1007T", "333M"],
    ["314M", "1017T", "334M"],
    ["316M", "1033T", "319M"],
    ["317M", "1009T", "318M"],
    ["320M", "1107T", "321M"],
    ["322M", "1011T", "425M"],
    ["323M", "1012T", "361M"],
    ["324M", "1031T", "342M"],
    ["325M", "1013T", "326M"],
    ["327M", "1082T", "349M"],
    ["328M", "1014T", "464M"],
    ["329M", "1015T", "366M"],
    ["330M", "1025T", "350M"],
    ["331M", "1050T", "400M"],
    ["332M", "1016T", "399M"],
    ["335M", "1045T", "387M"],
    ["336M", "1069T", "437M"],
    ["337M", "1019T", "438M"],
    ["338M", "1092T", "484M"],
    ["339M", "1020T", "340M"],
    ["341M", "1021T", "463M"],
    ["343M", "1010T", "384M"],
    ["344M", "1044T", "390M"],
    ["345M", "1023T", "346M"],
    ["347M", "1024T", "348M"],
    ["351M", "1026T", "352M"],
    ["353M", "1027T", "354M"],
    ["355M", "1028T", "356M"],
    ["357M", "1029T", "358M"],
    ["359M", "1030T", "360M"],
    ["362M", "1038T", "376M"],
    ["363M", "1032T", "364M"],
    ["365M", "1042T", "383M"],
    ["367M", "1034T", "368M"],
    ["369M", "1035T", "370M"],
    ["371M", "1036T", "372M"],
    ["373M", "1037T", "374M"],
    ["375M", "1094T", "488M"],
    ["377M", "1039T", "378M"],
    ["379M", "1040T", "380M"],
    ["381M", "1041T", "382M"],
    ["385M", "1043T", "386M"],
    ["389M", "1063T", "426M"],
    ["391M", "1047T", "392M"],
    ["393M", "1048T", "394M"],
    ["395M", "1046T", "396M"],
    ["397M", "1049T", "398M"],
    ["401M", "1051T", "402M"],
    ["403M", "1018T", "404M"],
    ["405M", "1053T", "406M"],
    ["407M", "1054T", "408M"],
    ["409M", "1055T", "410M"],
    ["411M", "1056T", "412M"],
    ["413M", "1057T", "414M"],
    ["415M", "1058T", "416M"],
    ["417M", "1059T", "418M"],
    ["419M", "1060T", "420M"],
    ["421M", "1061T", "422M"],
    ["423M", "1062T", "424M"],
    ["427M", "1052T", "487M"],
    ["428M", "1064T", "483M"],
    ["429M", "1065T", "430M"],
    ["431M", "1066T", "432M"],
    ["433M", "1067T", "434M"],
    ["435M", "1068T", "436M"],
    ["439M", "1070T", "440M"],
    ["441M", "1071T", "442M"],
    ["443M", "1072T", "444M"],
    ["445M", "1073T", "446M"],
    ["447M", "1074T", "448M"],
    ["449M", "1075T", "450M"],
    ["451M", "1076T", "452M"],
    ["453M", "1077T", "454M"],
    ["455M", "1078T", "456M"],
    ["457M", "1079T", "458M"],
    ["459M", "1080T", "460M"],
    ["461M", "1081T", "462M"],
    ["465M", "1083T", "466M"],
    ["467M", "1084T", "468M"],
    ["471M", "1086T", "472M"],
    ["473M", "1087T", "474M"],
    ["475M", "1088T", "476M"],
    ["477M", "1089T", "478M"],
    ["479M", "1090T", "480M"],
    ["481M", "1091T", "482M"],
    ["485M", "1093T", "486M"],
    ["489M", "1105T", "510M"],
    ["490M", "1095T", "509M"],
    ["491M", "1096T", "492M"],
    ["493M", "1097T", "494M"],
    ["495M", "1098T", "496M"],
    ["497M", "1099T", "498M"],
    ["499M", "1100T", "534M"],
    ["501M", "1101T", "502M"],
    ["503M", "1102T", "504M"],
    ["505M", "1103T", "506M"],
    ["507M", "1104T", "508M"],
    ["511M", "1106T", "512M"],
    ["513M", "1008T", "514M"],
    ["515M", "1108T", "516M"],
    ["517M", "1117T", "529M"],
    ["518M", "1126T", "551M"],
    ["519M", "1110T", "520M"],
    ["521M", "1111T", "522M"],
    ["523M", "1112T", "524M"],
    ["525M", "1113T", "526M"],
    ["527M", "1114T", "528M"],
    ["530M", "1115T", "552M"],
    ["531M", "1116T", "532M"],
    ["535M", "1118T", "536M"],
    ["537M", "1119T", "538M"],
    ["539M", "1120T", "540M"],
    ["541M", "1121T", "542M"],
    ["543M", "1122T", "544M"],
    ["545M", "1123T", "546M"],
    ["547M", "1124T", "548M"],
    ["549M", "1125T", "550M"],
    ["553M", "1127T", "554M"],
    ["561M", "1131T", "565M"],
    ["562M", "1133T", "566M"],
    ["563M", "1132T", "564M"],
    ["567M", "1134T", "568M"],
    ["569M", "1156T", "612M"],
    ["570M", "1135T", "661M"],
    ["571M", "1136T", "572M"],
    ["573M", "1137T", "574M"],
    ["575M", "1138T", "576M"],
    ["577M", "1139T", "578M"],
    ["579M", "1140T", "580M"],
    ["581M", "1141T", "584M"],
    ["582M", "1145T", "651M"],
    ["583M", "1022T", "589M"],
    ["586M", "585M"], // IEV 2-car (no trailer)
    ["587M", "1144T", "588M"],
    ["590M", "1174T", "647M"],
    ["591M", "1146T", "592M"],
    ["593M", "1147T", "594M"],
    ["595M", "1148T", "596M"],
    ["597M", "1149T", "598M"],
    ["599M", "1150T", "600M"],
    ["601M", "1151T", "602M"],
    ["603M", "1152T", "604M"],
    ["605M", "1153T", "606M"],
    ["607M", "1154T", "608M"],
    ["609M", "1155T", "610M"],
    ["611M", "1181T", "662M"],
    ["613M", "1157T", "614M"],
    ["615M", "1158T", "616M"],
    ["617M", "1159T", "618M"],
    ["619M", "1160T", "620M"],
    ["621M", "1161T", "622M"],
    ["623M", "1162T", "624M"],
    ["625M", "1163T", "626M"],
    ["627M", "1164T", "648M"],
    ["628M", "1176T", "652M"],
    ["629M", "1142T", "630M"],
    ["631M", "1166T", "632M"],
    ["634M", "633M"], // IEV 2-car (no trailer)
    ["635M", "1168T", "636M"],
    ["637M", "1169T", "638M"],
    ["639M", "1170T", "640M"],
    ["641M", "1187T", "674M"],
    ["642M", "1171T", "673M"],
    ["643M", "1172T", "644M"],
    ["645M", "1173T", "646M"],
    ["649M", "1175T", "650M"],
    ["653M", "1177T", "654M"],
    ["655M", "1178T", "656M"],
    ["657M", "1179T", "658M"],
    ["659M", "1180T", "660M"],
    ["663M", "1182T", "664M"],
    ["665M", "1183T", "666M"],
    ["667M", "1184T", "668M"],
    ["669M", "1185T", "670M"],
    ["675M", "1188T", "676M"],
    ["677M", "1189T", "678M"],
    ["679M", "1190T", "680M"],
    ["691M", "1196T", "692M"],
    ["693M", "1197T", "694M"],
    ["695M", "1198T", "696M"],
    ["697M", "1199T", "698M"],
  ];

  for (const cars of sets) {
    const unit = cars.length === 3 ? cars[1] : cars.join("-");
    unitMap.set(unit, cars);
    for (const car of cars) carMap.set(car, unit);
  }

  return { carMap, unitMap };
}

function getRegionalCoachFleet(_vehicleId: string): Fleet | null {
  return { image: "/fleet/coach/coach.png" };
}

/**
 * @see {@link https://vicsig.net/suburban/train/Siemens|Vicsig }
 */
function buildSiemensMaps() {
  const carMap = new Map<string, string>();
  const unitMap = new Map<string, string[]>();

  for (let n = 1; n <= 72; n++) {
    const cars = [`${700 + 2 * n - 1}M`, `${2500 + n}T`, `${700 + 2 * n}M`];
    const unit = cars[1];
    unitMap.set(unit, cars);
    for (const car of cars) carMap.set(car, unit);
  }

  return { carMap, unitMap };
}

/**
 * @see {@link https://vicsig.net/suburban/train/X'Trapolis-2|Vicsig }
 */
function buildXt2Maps() {
  const XT2_SERIES = [8100, 8200, 8300, 8400, 8500, 8600] as const;
  const carMap = new Map<string, string>();
  const unitMap = new Map<string, string[]>();

  function add(unit: string, n: number) {
    const cars = XT2_SERIES.map((s) => `${s + n}`);
    unitMap.set(unit, cars);
    for (const car of cars) {
      carMap.set(car, unit);
      carMap.set(`${car}M`, unit);
    }
  }

  for (let i = 1; i <= 25; i++) add(`${8000 + i}`, i);

  return { carMap, unitMap };
}

/**
 * @see {@link https://vicsig.net/suburban/train/HCMT|Vicsig }
 */
function buildHcmtMaps() {
  const HCMT_SERIES = [9000, 9100, 9200, 9300, 9700, 9800, 9900] as const;
  const carMap = new Map<string, string>();
  const unitMap = new Map<string, string[]>();

  function add(unit: string, n: number) {
    const cars = HCMT_SERIES.map((s) => `${s + n}M`);
    unitMap.set(unit, cars);
    for (const car of cars) carMap.set(car, unit);
  }

  for (let i = 1; i <= 65; i++) add(`E${String(i).padStart(3, "0")}`, i);
  for (let i = 0; i < 5; i++) add(`E${201 + i}`, 66 + i);

  return { carMap, unitMap };
}

export type FleetRosterEntry = {
  fleet: Fleet;
  id: string;
  routeType: RouteType;
};

// Every known fleet vehicle enumerated from the rosters above — tram/regional numeric ranges plus every
// metro unit — each with a representative id (a number, or a metro car that resolves its full set) and its
// fleet. Lets search offer "dummy" vehicles by class even when none are live. Built once, lazily. A number
// in the 7001–7022 tram/Sprinter overlap yields BOTH a tram and a regional entry (distinct classes to
// search); a typed-number lookup still prefers trams via getFleet's order.
export const getFleetRoster = once((): FleetRosterEntry[] => {
  const out: FleetRosterEntry[] = [];
  for (let n = 1; n <= 7100; n++) {
    const id = String(n);
    const tram = getTramFleet(id);
    if (tram) out.push({ routeType: RouteType.Tram, id, fleet: tram });
    const rail = getRailFleet(id);
    if (rail) out.push({ routeType: RouteType.Rail, id, fleet: rail });
  }
  // One entry per metro unit; its first car resolves the full (multi-car) fleet.
  for (const maps of [
    xt1Maps(),
    comengMaps(),
    siemensMaps(),
    xt2Maps(),
    hcmtMaps(),
  ]) {
    for (const cars of maps.unitMap.values()) {
      const fleet = getUrbanRailFleet(cars[0]);
      if (fleet)
        out.push({ routeType: RouteType.UrbanRail, id: cars[0], fleet });
    }
  }
  return out;
});

/** Every fleet class in the roster, grouped by the mode that runs it — the options behind the map's
 *  class filter (see FilterHeader). Built once: the roster is a pure function of the id tables above.
 *
 *  Keyed by `label ?? name`, which is what a class IS called on a marker and in search; an entry with
 *  neither is skipped, since there would be nothing to show or to match on. */
export const getFleetClassesByMode = once((): Map<RouteType, string[]> => {
  const byMode = new Map<RouteType, Set<string>>();
  for (const { routeType, fleet } of getFleetRoster()) {
    const label = fleet.label ?? fleet.name;
    if (!label) continue;
    const set = byMode.get(routeType) ?? new Set<string>();
    set.add(label);
    byMode.set(routeType, set);
  }
  return new Map(
    [...byMode].map(([routeType, set]) => [
      routeType,
      [...set].sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
    ]),
  );
});

/** The class a vehicle belongs to, as the filter names it. Null when no roster claims the id. */
export const fleetClassOf = (
  routeType: RouteType | undefined,
  vehicleId: string,
): string | null => {
  const fleet = getFleet(routeType, vehicleId);
  return fleet?.label ?? fleet?.name ?? null;
};
