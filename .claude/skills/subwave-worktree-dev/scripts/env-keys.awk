# Dotenv records by key, with merge-env.awk's rules (a quoted value may span
# lines; `export ` and spaces around `=` are allowed). Nothing is executed or
# interpolated.
#
#   awk -v mode=drop -v keys=STATE_DIR,STEMS_DIR -f env-keys.awk FILE
#       print FILE without the records of those keys, everything else verbatim
#   awk -v mode=get -v keys=STATE_DIR -f env-keys.awk FILE
#       print the last value of that key, outer quotes removed (empty if unset)
#   awk -v mode=getq -v keys=STATE_DIR -f env-keys.awk FILE
#       the same, after its quote and a tab: ' or " or nothing. Compose expands $
#       in an unquoted or double-quoted value, never in a single-quoted one.

function scan_quotes(text, start,    i, char) {
    for (i = start; i <= length(text); i++) {
        char = substr(text, i, 1)
        if (char == "\\") {
            i++
        } else if (char == quote) {
            quote = ""
            return
        }
    }
}

function unquote(v,    first) {
    sub(/^[[:space:]]+/, "", v)
    first = substr(v, 1, 1)
    if (first == "\"" || first == sprintf("%c", 39)) {
        v = substr(v, 2)
        sub(first "[^" first "]*$", "", v)
        return v
    }
    sub(/[[:space:]]+#.*$/, "", v)
    sub(/[[:space:]]+$/, "", v)
    return v
}

function quote_of(v,    first) {
    sub(/^[[:space:]]+/, "", v)
    first = substr(v, 1, 1)
    return (first == "\"" || first == sprintf("%c", 39)) ? first : ""
}

function finish_record() {
    if (mode == "drop") {
        if (!(key in wanted)) printf "%s\n", record
    } else if (key in wanted) {
        found = unquote(value_text)
        found_quote = quote_of(value_text)
    }
    record = ""
    key = ""
}

BEGIN {
    n = split(keys, list, ",")
    for (i = 1; i <= n; i++) wanted[list[i]] = 1
}

{
    if (quote != "") {
        record = record "\n" $0
        value_text = value_text "\n" $0
        scan_quotes($0, 1)
    } else {
        assignment = $0
        sub(/^[[:space:]]+/, "", assignment)
        sub(/^export[[:space:]]+/, "", assignment)
        if (assignment !~ /^[^#=[:space:]]+[[:space:]]*=/) {
            if (mode == "drop") printf "%s\n", $0
            next
        }
        key = assignment
        sub(/=.*/, "", key)
        sub(/[[:space:]]+$/, "", key)
        value_text = assignment
        sub(/^[^=]*=[[:space:]]*/, "", value_text)
        record = $0
        first = substr(value_text, 1, 1)
        if (first == "\"" || first == sprintf("%c", 39)) {
            quote = first
            scan_quotes(value_text, 2)
        }
    }
    if (quote == "") finish_record()
}

END {
    if (quote != "") {
        print "[prep] cannot read an unterminated quoted dotenv value" > "/dev/stderr"
        exit 2
    }
    if (mode == "get") printf "%s", found
    if (mode == "getq") printf "%s\t%s", found_quote, found
}
