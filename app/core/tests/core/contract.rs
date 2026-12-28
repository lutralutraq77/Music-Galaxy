use galaxy_core::agents::{Ask, Door, NewKey, Work};
use galaxy_core::albums::{Album, Match, Sought, Wanted};
use galaxy_core::claude;
use galaxy_core::downloads::{Downloads, Wish};
use galaxy_core::map::OnMap;
use galaxy_core::portraits::{InView, Portraits};
use galaxy_core::songs::{Songs, Track, Who};
use galaxy_core::speech::Spoken;
use galaxy_core::store::Artist;
use galaxy_core::taste::Company;
use galaxy_core::{Heard, Playable, Sorry, Start};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

fn contract(name: &str) -> Value {
    serde_json::from_slice(&std::fs::read(format!("{}/../contract/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap()).unwrap()
}

/// Every example can be read, and is written again exactly the same.
fn same<T: Serialize + DeserializeOwned>(examples: &Value) {
    let examples: Vec<&Value> = examples.as_object().map(|all| all.values().collect()).or(examples.as_array().map(|all| all.iter().collect())).unwrap();
    assert!(!examples.is_empty());
    for example in examples {
        let read: T = serde_json::from_value(example.clone()).unwrap();
        let written: Value = serde_json::from_str(&serde_json::to_string(&read).unwrap()).unwrap();
        assert_eq!(&written, example);
    }
}

#[test]
fn both_sides_mean_the_same() {
    let songs = contract("songs");
    same::<Songs>(&songs["answers"]);
    same::<Sorry>(&songs["sorry"]);
    let who: Who = serde_json::from_value(songs["ask"].clone()).unwrap();
    assert_eq!((who.name.as_str(), who.albums.len()), ("Spiritbox", 2));
    let portraits = contract("portraits");
    same::<Portraits>(&serde_json::json!([portraits["answer"]]));
    let view: InView = serde_json::from_value(portraits["ask"].clone()).unwrap();
    assert_eq!((view.who.len(), view.ahead[0].name.as_str()), (3, "Gojira"));
    assert!(view.who[2].namesake && !view.who[0].namesake);
    let face = contract("face");
    same::<Option<String>>(&face["answers"]);
    same::<Sorry>(&face["sorry"]);
    assert_eq!(serde_json::from_value::<Who>(face["ask"].clone()).unwrap().name, "Spiritbox");
    let find = contract("find");
    same::<Playable>(&find["answers"]);
    same::<Sorry>(&find["sorry"]);
    same::<Track>(&Value::Array(vec![find["ask"].clone()]));
    let albums = contract("albums");
    same::<Wanted>(&albums["ask"]);
    same::<Vec<Option<String>>>(&albums["answers"]);
    let album = contract("album");
    same::<Wanted>(&Value::Array(vec![album["ask"].clone()]));
    same::<Album>(&album["answers"]);
    let matching = contract("matching");
    same::<Sought>(&Value::Array(vec![matching["ask"].clone(), matching["correct"]["sought"].clone()]));
    same::<Match>(&matching["answers"]);
    for sorry in [&albums["sorry"], &album["sorry"], &matching["sorry"], &matching["sorryAfterCorrect"]] {
        same::<Sorry>(sorry);
    }
    let downloads = contract("downloads");
    same::<Wish>(&downloads["ask"]);
    same::<Sought>(&downloads["remove"]);
    same::<Downloads>(&downloads["answers"]);
    same::<Sorry>(&downloads["sorry"]);
    let agents = contract("agents");
    same::<Ask>(&agents["asks"]);
    same::<Door>(&serde_json::json!([agents["answers"]["door"]]));
    same::<NewKey>(&serde_json::json!([agents["answers"]["key"]]));
    same::<Work>(&serde_json::json!([agents["answers"]["work"], agents["answers"]["off"]]));
    same::<Sorry>(&agents["sorry"]);
    let claude = contract("claude");
    same::<claude::Ask>(&claude["asks"]);
    same::<claude::Standing>(&claude["states"]);
    same::<claude::Step>(&claude["steps"]);
    same::<Sorry>(&claude["sorry"]);
    let alike = contract("alike");
    same::<Company>(&alike["answers"]);
    same::<Sorry>(&alike["sorry"]);
    same::<Artist>(&Value::Array(vec![alike["ask"].clone()]));
    let words = contract("words");
    same::<Spoken>(&Value::Array(vec![words["ask"].clone()]));
    same::<String>(&words["answers"]);
    same::<Sorry>(&words["sorry"]);
    let places = contract("on_map");
    same::<Artist>(&places["ask"]);
    same::<OnMap>(&places["answers"]);
    same::<Sorry>(&places["sorry"]);
    let kept = contract("kept");
    same::<Start>(&kept["answers"]);
    same::<Sorry>(&kept["sorry"]);
    let heard: Heard = serde_json::from_value(kept["heard"].clone()).unwrap();
    assert_eq!((heard.title.as_str(), heard.ended), ("Lucky", true));
}
