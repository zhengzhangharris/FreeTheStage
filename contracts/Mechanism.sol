// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Public negotiation rules plus sealed valuations (commit-reveal).
/// The referee (solver/judge operator) creates the negotiation and settles the outcome.
contract Mechanism {
    struct Rules {
        uint32 rounds;
        uint256 minPrice;
        uint256 maxPrice;
        uint256 step;
    }

    struct Negotiation {
        address referee;
        address seller;
        address buyer;
        Rules rules;
        bytes32 sellerCommit;
        bytes32 buyerCommit;
        bool settled;
        bool deal;
        uint256 price;
        bytes1 sellerGrade;
        bytes1 buyerGrade;
        bool sellerRevealed;
        bool buyerRevealed;
        uint256 sellerValue;
        uint256 buyerValue;
    }

    mapping(uint256 => Negotiation) internal negotiations;
    uint256 public count;

    event Created(uint256 indexed id, address indexed seller, address indexed buyer, Rules rules);
    event Committed(uint256 indexed id, address indexed party, bytes32 commitment);
    event Settled(uint256 indexed id, bool deal, uint256 price, bytes1 sellerGrade, bytes1 buyerGrade);
    event Revealed(uint256 indexed id, address indexed party, uint256 value);

    function create(address seller, address buyer, Rules calldata rules) external returns (uint256 id) {
        require(rules.minPrice <= rules.maxPrice && rules.rounds > 0, "bad rules");
        id = ++count;
        Negotiation storage n = negotiations[id];
        (n.referee, n.seller, n.buyer, n.rules) = (msg.sender, seller, buyer, rules);
        emit Created(id, seller, buyer, rules);
    }

    function get(uint256 id) external view returns (Negotiation memory) {
        return negotiations[id];
    }

    function commitment(uint256 value, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(value, salt));
    }

    function commit(uint256 id, bytes32 c) external {
        Negotiation storage n = negotiations[id];
        require(!n.settled, "settled");
        if (msg.sender == n.seller) {
            require(n.sellerCommit == 0, "committed");
            n.sellerCommit = c;
        } else if (msg.sender == n.buyer) {
            require(n.buyerCommit == 0, "committed");
            n.buyerCommit = c;
        } else revert("not a party");
        emit Committed(id, msg.sender, c);
    }

    function settle(uint256 id, bool deal, uint256 price, bytes1 sellerGrade, bytes1 buyerGrade) external {
        Negotiation storage n = negotiations[id];
        require(msg.sender == n.referee, "not referee");
        require(!n.settled, "settled");
        require(n.sellerCommit != 0 && n.buyerCommit != 0, "missing commit");
        require(!deal || (price >= n.rules.minPrice && price <= n.rules.maxPrice), "price out of range");
        require(_isGrade(sellerGrade) && _isGrade(buyerGrade), "bad grade");
        (n.settled, n.deal, n.price, n.sellerGrade, n.buyerGrade) = (true, deal, deal ? price : 0, sellerGrade, buyerGrade);
        emit Settled(id, deal, n.price, sellerGrade, buyerGrade);
    }

    function reveal(uint256 id, uint256 value, bytes32 salt) external {
        Negotiation storage n = negotiations[id];
        require(n.settled, "not settled");
        bytes32 c = commitment(value, salt);
        if (msg.sender == n.seller) {
            require(!n.sellerRevealed && c == n.sellerCommit, "bad reveal");
            (n.sellerRevealed, n.sellerValue) = (true, value);
        } else if (msg.sender == n.buyer) {
            require(!n.buyerRevealed && c == n.buyerCommit, "bad reveal");
            (n.buyerRevealed, n.buyerValue) = (true, value);
        } else revert("not a party");
        emit Revealed(id, msg.sender, value);
    }

    function _isGrade(bytes1 g) private pure returns (bool) {
        return g == "A" || g == "B" || g == "C";
    }
}
